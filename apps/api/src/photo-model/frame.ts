/**
 * OC-11 (rules 17, 18) — the frame layer of the hybrid route. A model that cannot place a thin frame by coordinates is
 * given named points instead: landmarks on the parts of the current draft as the engine builds them (its rings and its
 * solid parts) and on the frame as the product's phone scan measured it (its feet, its wide floor contacts and the
 * pieces traced through its slices). It answers with bars between those points, each end a landmark or a landmark plus
 * an offset in mm; this file turns the bars into cylinders and puts them in the draft in place of its frame. Everything
 * else in the draft stays.
 *
 * OC-10a part 4 made it serve any product: the landmarks are named from the data (a ring by its id in the draft, a part by
 * its id), a frame needs no ring, and the connection check knows every ring and solid part a bar may end on. The names
 * `hoop` and `hub` remain for the chair the spike measured: `DraftGeometry.hoop` is the draft's largest ring and `.hub`
 * the small ring a radial panel of cords hangs from, and a caller that passes only those two is served as before.
 *
 * Pure: no files, no network. The job's `FRAME` step calls it, and the spike's frame mode
 * (`apps/api/test/live/capture/spike.live.ts`) feeds it and builds what it returns.
 */
import { blueprintFromDraft, expandBlueprint, planeAxes, type Point3 } from '@keyif/scene-engine/blueprint';

type Json = Record<string, unknown>;
export interface Mm3 { x: number; y: number; z: number }
export interface Landmark extends Mm3 { name: string; what: string }
export interface BoxMm { width: number; depth: number; height: number }

const round = (value: number) => Math.round(value);
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const num = (value: unknown, fallback = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const mm3 = (value: unknown): Mm3 => {
  const v = isObject(value) ? value : {};
  return { x: num(v.x), y: num(v.y), z: num(v.z) };
};

// ---------------------------------------------------------------------------------------------------------------
// The hoop's landmarks

export interface DraftRing { id: string; centre: Mm3; normal: Mm3; radius: number; ellipse: number; material: string }

/** The rings of a draft, read leniently (a draft is the model's JSON). */
export function draftRings(draft: unknown): DraftRing[] {
  const rings = isObject(draft) && Array.isArray(draft.rings) ? draft.rings : [];
  return rings.filter(isObject).map((ring) => ({
    id: String(ring.id ?? ''),
    centre: mm3(ring.centre),
    normal: mm3(ring.normal),
    radius: num(ring.radius),
    ellipse: num(ring.ellipse, 1) || 1,
    material: String(ring.material ?? ''),
  }));
}

/** The largest ring of the draft: the hoop of a hoop chair. Null without rings. */
export const hoopOf = (draft: unknown): DraftRing | null =>
  draftRings(draft).reduce<DraftRing | null>((best, ring) => (best === null || ring.radius > best.radius ? ring : best), null);

/**
 * The point of a ring's centre line at `deg`, as the engine draws it: 0 on the ring's right (+x), 90 at its top (the
 * in-plane direction nearest straight up, towards the back on a hoop tilted back), 180 on its left, 270 at its bottom.
 */
export function ringPoint(ring: DraftRing, deg: number): Mm3 {
  const axes = planeAxes([ring.normal.x, ring.normal.y, ring.normal.z]);
  if (!axes) return { ...ring.centre };
  const a = (deg * Math.PI) / 180;
  const [cu, sv] = [ring.radius * Math.cos(a), ring.radius * ring.ellipse * Math.sin(a)];
  return {
    x: ring.centre.x + cu * axes.u[0] + sv * axes.v[0],
    y: ring.centre.y + cu * axes.u[1] + sv * axes.v[1],
    z: ring.centre.z + cu * axes.u[2] + sv * axes.v[2],
  };
}

/**
 * A ring as it is built: its centre, its in-plane axes (u its right, v its top, as the engine draws it), its radii and
 * its tube, all in the draft's millimetres.
 */
export interface RingGeom { centre: Mm3; u: Mm3; v: Mm3; radius: number; radiusV: number; tube: number }

const toMm3 = (p: readonly number[]): Mm3 => ({ x: p[0]!, y: p[1]!, z: p[2]! });

/** A draft's ring as the engine would place it before fitting it into the box. Null for a ring with no direction. */
export function ringGeomOf(ring: DraftRing, tube = 0): RingGeom | null {
  const axes = planeAxes([ring.normal.x, ring.normal.y, ring.normal.z]);
  if (!axes) return null;
  return { centre: { ...ring.centre }, u: toMm3(axes.u), v: toMm3(axes.v), radius: ring.radius, radiusV: ring.radius * ring.ellipse, tube };
}

/** The point of a built ring's centre line at `deg` (0 along u, 90 along v). */
export function geomPoint(ring: RingGeom, deg: number): Mm3 {
  const a = (deg * Math.PI) / 180;
  const [cu, sv] = [ring.radius * Math.cos(a), ring.radiusV * Math.sin(a)];
  return { x: ring.centre.x + cu * ring.u.x + sv * ring.v.x, y: ring.centre.y + cu * ring.u.y + sv * ring.v.y, z: ring.centre.z + cu * ring.u.z + sv * ring.v.z };
}

/** A ring of the model as built that a bar may meet. Its name is its id in the draft; a panel's hub ring is `<panel>.hub`. */
export interface BuiltRing {
  name: string;
  /** `hub`: the small ring a radial panel of cords hangs from at its low point; `ring`: a ring of the draft. */
  kind: 'ring' | 'hub';
  role: string;
  material: string;
  geom: RingGeom;
  /** What is inside it: a solid panel (a bar may end on it), cords (it may not) or nothing. */
  filled: 'solid' | 'cords' | 'open';
}

/** A solid part of the model as built (a top, a body, a shelf), as its box in the draft's millimetres. */
export interface BuiltSolid { name: string; role: string; material: string; min: Mm3; max: Mm3 }

export interface DraftGeometry {
  /** The draft's largest ring as built (the hoop of a hoop chair), or null. */
  hoop: RingGeom | null;
  /** The round hub at the bottom of a radial bowl of cords, as built, or null when the draft has none. */
  hub: RingGeom | null;
  /** Every ring a bar may meet, as built: the draft's rings that are not frame, cushion or handle, and the hubs of its panels. */
  rings: BuiltRing[];
  /** Every solid part a bar may end on, as built: the draft's boxes that are not frame, cushion, handle, door or drawer. */
  solids: BuiltSolid[];
  notes: string[];
}

/** A name a point may start with (`POINT`); a part whose id is anything else gets no landmarks. */
const PART_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;
/** Parts no bar is held by. */
const SOFT_ROLES = new Set(['cushion', 'handle']);
const FRONT_ROLES = new Set(['door', 'drawer']);

/**
 * Where the draft's parts really are once the engine has expanded it into the box, in the draft's millimetres: every
 * ring and solid part that a frame may be fitted to, named from the draft. A copy made by `mirror` or `repeat` is
 * `<id>_2`, `<id>_3`... The frame's own parts (see `isFramePart`) are left out: they are what the bars replace.
 */
export function draftGeometry(draft: unknown, box: BoxMm): DraftGeometry {
  const notes: string[] = [];
  const size = { width: box.width / 1000, depth: box.depth / 1000, height: box.height / 1000 };
  const { blueprint, notes: draftNotes } = blueprintFromDraft(draft, size);
  if (!blueprint) return { hoop: null, hub: null, rings: [], solids: [], notes: ['the draft does not convert to a blueprint', ...draftNotes] };
  const low: Point3 = [-size.width / 2, 0, -size.depth / 2];
  const high: Point3 = [size.width / 2, size.height, size.depth / 2];
  const instances = expandBlueprint(blueprint, { box: { min: low, max: high } });
  const mm = (p: readonly number[]): Mm3 => ({ x: p[0]! * 1000 + box.width / 2, y: p[1]! * 1000, z: p[2]! * 1000 + box.depth / 2 });
  type RingInstance = Extract<(typeof instances)[number], { kind: 'ring' }>;
  const geom = (ring: RingInstance): RingGeom => ({
    centre: mm(ring.frame.centre),
    u: toMm3(ring.frame.u),
    v: toMm3(ring.frame.v),
    radius: ring.radius * 1000,
    radiusV: (ring.radiusV ?? ring.radius) * 1000,
    tube: ring.tube * 1000,
  });
  const ringInstances = instances.filter((i): i is RingInstance => i.kind === 'ring');
  const hoopId = hoopOf(draft)?.id;
  const hoopRing = ringInstances.find((r) => r.part === hoopId);
  const radialPanels = new Set(blueprint.panels.filter((panel) => panel.fill.kind === 'cords' && panel.fill.pattern === 'radial').map((panel) => panel.id));
  const hubRing = ringInstances.find((r) => radialPanels.has(r.part));
  if (!hoopRing) notes.push('no hoop was built');
  if (!hubRing) notes.push('no hub was built (no radial cords with a hub radius)');

  const metals = new Set(blueprint.materials.filter((m) => m.preset.startsWith('metal')).map((m) => m.id));
  const isFrame = (part: { role: string; material: string }) => FRAME_ROLES.has(part.role) && metals.has(part.material);
  const panelIds = new Set(blueprint.panels.map((panel) => panel.id));
  const draftRingIds = new Set(blueprint.rings.map((ring) => ring.id));
  const seen = new Map<string, number>();
  const named = (base: string): string | null => {
    if (!PART_NAME.test(base.split('.')[0]!)) return null;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}_${n}`;
  };
  const rings: BuiltRing[] = [];
  for (const ring of ringInstances) {
    const hub = panelIds.has(ring.part) && !draftRingIds.has(ring.part);
    if (!hub && (isFrame(ring) || SOFT_ROLES.has(ring.role))) continue;
    const name = named(hub ? `${ring.part}.hub` : ring.part);
    if (!name) continue;
    const fill = hub ? null : blueprint.panels.find((panel) => panel.ring === ring.part)?.fill;
    rings.push({ name, kind: hub ? 'hub' : 'ring', role: ring.role, material: ring.material, geom: geom(ring), filled: fill ? (fill.kind === 'solid' ? 'solid' : 'cords') : 'open' });
  }
  const solids: BuiltSolid[] = [];
  for (const part of instances) {
    if (part.kind !== 'box' || part.part.includes('.') || isFrame(part) || SOFT_ROLES.has(part.role) || FRONT_ROLES.has(part.role)) continue;
    const name = named(part.part);
    if (name) solids.push({ name, role: part.role, material: part.material, min: roundMm(mm(part.min)), max: roundMm(mm(part.max)) });
  }
  return { hoop: hoopRing ? geom(hoopRing) : null, hub: hubRing ? geom(hubRing) : null, rings, solids, notes };
}

/**
 * Named points of the hub: the centre of its open hole (where no bar ends) and the centre line of its ring every `step`
 * degrees (hubring@0 its right, @90 its back/top in the tilted plane of the bowl, @180 its left, @270 its front/bottom).
 * Bars that hold the hub end on its ring, each at its own side.
 */
export function hubLandmarks(hub: RingGeom, step = 30): Landmark[] {
  const side: Record<number, string> = { 0: 'right', 90: 'back (its top in the tilted plane of the bowl)', 180: 'left', 270: 'front (its bottom in the tilted plane of the bowl)' };
  const out: Landmark[] = [
    { name: 'hub', what: `the centre of the round hub at the bottom of the bowl where all the cords meet: an open hole, nothing ends here (its ring has radius ${round(hub.radius)} mm, tube ${round(hub.tube)} mm)`, ...roundMm(hub.centre) },
  ];
  for (let deg = 0; deg < 360; deg += step) {
    out.push({ name: `hubring@${deg}`, what: `the hub's ring at ${deg}°${side[deg] ? `, its ${side[deg]}` : ''}, on the centre line of its tube`, ...roundMm(geomPoint(hub, deg)) });
  }
  return out;
}

/** Named points on the hoop's centre line: its four main points and every `step` degrees between them. */
export function hoopLandmarks(ring: RingGeom, step = 30): Landmark[] {
  const named: Record<number, [string, string]> = {
    0: ['hoop.right', 'the hoop at its right side (largest x), 0°'],
    90: ['hoop.back-top', 'the top of the hoop, at the back, 90°'],
    180: ['hoop.left', 'the hoop at its left side (smallest x), 180°'],
    270: ['hoop.front-bottom', 'the lowest point of the hoop, at the front, 270°'],
  };
  const out: Landmark[] = [];
  for (let deg = 0; deg < 360; deg += step) {
    const p = geomPoint(ring, deg);
    const [name, what] = named[deg] ?? [`hoop@${deg}`, `the hoop at ${deg}° (0 right, 90 top at the back, 180 left, 270 bottom at the front)`];
    out.push({ name, what: `${what}, on the centre line of its tube (tube radius ${round(ring.tube)} mm)`, x: round(p.x), y: round(p.y), z: round(p.z) });
  }
  out.push({ name: 'hoop.centre', what: 'the centre of the hoop\'s circle (in the air, inside the bowl)', ...roundMm(ring.centre) });
  return out;
}

const roundMm = (p: Mm3): Mm3 => ({ x: round(p.x), y: round(p.y), z: round(p.z) });

/**
 * Named points on a built ring's centre line, every `step` degrees, and its centre: `<ring>@<deg>` and `<ring>.centre`.
 * What each line says comes from the ring as built: which of the points is its highest, lowest, leftmost, rightmost,
 * rearmost and foremost, so nobody has to know how the engine counts a ring's degrees.
 */
export function ringLandmarks(ring: BuiltRing, step = 30): Landmark[] {
  const degs: number[] = [];
  for (let deg = 0; deg < 360; deg += step) degs.push(deg);
  const points = degs.map((deg) => geomPoint(ring.geom, deg));
  const extremes: [keyof Mm3, 1 | -1, string][] = [
    ['y', 1, 'its highest point'], ['y', -1, 'its lowest point'],
    ['x', -1, 'its leftmost point'], ['x', 1, 'its rightmost point'],
    ['z', -1, 'its rearmost point'], ['z', 1, 'its foremost point'],
  ];
  const tags = degs.map((): string[] => []);
  for (const [axis, sign, label] of extremes) {
    const values = points.map((p) => p[axis] * sign);
    const best = Math.max(...values);
    // A ring that lies flat has no highest point: an extreme is named only when the ring spans that axis.
    if (best - Math.min(...values) < 20) continue;
    const at = values.indexOf(best);
    if (values.filter((value) => best - value < 1).length === 1) tags[at]!.push(label);
  }
  const whose = ring.kind === 'hub' ? `the small ring "${ring.name}" where the cords of "${ring.name.replace(/\.hub(_\d+)?$/, '')}" meet` : `ring "${ring.name}"`;
  const out: Landmark[] = degs.map((deg, i) => ({
    name: `${ring.name}@${deg}`,
    what: `${whose} at ${deg}°${tags[i]!.length ? `, ${tags[i]!.join(' and ')}` : ''}, on the centre line of its tube (tube radius ${round(ring.geom.tube)} mm)`,
    ...roundMm(points[i]!),
  }));
  const inside = ring.filled === 'solid' ? 'on the solid panel that fills it' : ring.filled === 'cords' ? 'in the air among the cords that fill it: no bar ends here' : 'in the air, an open hole: no bar ends here';
  out.push({ name: `${ring.name}.centre`, what: `the centre of ${whose} (radius ${round(ring.geom.radius)} mm, role ${ring.role}, material ${ring.material}), ${inside}`, ...roundMm(ring.geom.centre) });
  return out;
}

/** Named points on a built solid part: the centre and the four corners of its underside, and the centre of its top. */
export function solidLandmarks(solid: BuiltSolid): Landmark[] {
  const { min, max } = solid;
  const mid = { x: round((min.x + max.x) / 2), z: round((min.z + max.z) / 2) };
  const spans = `part "${solid.name}" (role ${solid.role}) spans x ${min.x} to ${max.x}, y ${min.y} to ${max.y}, z ${min.z} to ${max.z}`;
  const corner = (name: string, x: number, z: number, where: string): Landmark => ({ name: `${solid.name}.under.${name}`, what: `the ${where} corner of the underside of part "${solid.name}"`, x, y: min.y, z });
  return [
    { name: `${solid.name}.under`, what: `the centre of the underside of a solid part: ${spans}`, x: mid.x, y: min.y, z: mid.z },
    corner('back-left', min.x, min.z, 'back left'),
    corner('back-right', max.x, min.z, 'back right'),
    corner('front-left', min.x, max.z, 'front left'),
    corner('front-right', max.x, max.z, 'front right'),
    { name: `${solid.name}.top`, what: `the centre of the top face of part "${solid.name}"`, x: mid.x, y: max.y, z: mid.z },
  ];
}

/** How many solid parts get landmarks: the largest ones. A frame meets the big parts; a list of every slat helps nobody. */
export const SOLID_LANDMARK_PARTS = 6;

/**
 * Every landmark of a frame call: the built rings and the largest solid parts of the draft, then the scan's feet, wide
 * floor contacts, traced pieces and loose thin pieces. Works with no ring, no solid part or an unusable scan (its lists
 * are then empty): what is left is what the product has.
 */
export function frameLandmarks(geometry: Pick<DraftGeometry, 'rings' | 'solids'>, scan: Pick<ScanLandmarks, 'feet' | 'bases' | 'chains' | 'loose'>): Landmark[] {
  const volume = (s: BuiltSolid) => (s.max.x - s.min.x) * (s.max.y - s.min.y) * (s.max.z - s.min.z);
  const solids = [...geometry.solids].sort((a, b) => volume(b) - volume(a)).slice(0, SOLID_LANDMARK_PARTS);
  return [
    ...geometry.rings.flatMap((ring) => ringLandmarks(ring)),
    ...geometry.solids.filter((solid) => solids.includes(solid)).flatMap(solidLandmarks),
    ...scan.feet,
    ...scan.bases.map(({ name, what, x, y, z }) => ({ name, what, x, y, z })),
    ...scan.chains.flatMap((chain) => chain.points),
    ...scan.loose,
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// The scan's landmarks

export interface ScanCluster { id: string; x: number; y: number; z: number; sizeX: number; sizeZ: number; count: number; extrapolated?: boolean }
/** Why a scan's feet and slices may not be used as landmarks (the worker's `LandmarkBlock`). */
export type ScanLandmarkBlock = 'YAW_UNTRUSTED' | 'FACING_UNDECIDED' | 'SIZE_MISMATCH';
/**
 * `scan-measure.json` as the worker writes it, as far as this file reads it. The fields marked optional are written since
 * OC-10a part 3a; a file without them comes from the older worker (the spike's stored runs) and is read as before.
 */
export interface ScanMeasureJson {
  alignment: {
    yawDeg: number; symmetry: number; topZmm: number; method: string;
    /** Whether the turn about the up axis can be believed. */
    trusted?: boolean;
    /** Which way the product faces after the turn, when that could be decided. */
    facing?: 'top-at-back' | 'symmetric' | 'undecided';
  };
  /**
   * Whether `feet`, `bases` and `slices` may be used as landmarks in the blueprint's frame. False: the frame is
   * `FRAME_UNMEASURED` (spec D4) and `landmarksBlockedBy` lists every reason. Absent (older worker): usable.
   */
  landmarksUsable?: boolean;
  landmarksBlockedBy?: ScanLandmarkBlock[];
  scanSize: { x: number; y: number; z: number };
  declared: { x: number; y: number; z: number };
  feet: ScanCluster[];
  /** Floor contacts wider than a foot (a plinth, a box on its bottom): their centre and extent. Absent: none known. */
  bases?: ScanCluster[];
  slices: { y: number; clusters: ScanCluster[] }[];
}

/** A leg (or strut) followed up through the slices from a foot: its points from the floor up. */
export interface Chain { name: string; points: Landmark[] }

export interface ScanLandmarks {
  feet: Landmark[];
  chains: Chain[];
  /** Thin clusters of the slices that belong to no chain. */
  loose: Landmark[];
  /** How many clusters were wider than `thin` (surfaces and webs, not bars): left out. */
  dropped: number;
  notes: string[];
  /**
   * False when the scan says its feet and slices cannot be placed (`landmarksUsable: false`): feet, chains, loose points and
   * bases are then empty, `blockedBy` holds the reasons and `notes` names them; the frame is `FRAME_UNMEASURED`.
   */
  usable: boolean;
  blockedBy: ScanLandmarkBlock[];
  /** The wide floor contacts, B1.. : centre and extent in mm. Empty when blocked (their places cannot be trusted either). */
  bases: (Landmark & { sizeX: number; sizeZ: number })[];
  /** How many wide floor contacts the scan has, also when blocked: more than none means it stands on a base, not only on legs. */
  baseCount: number;
}

const BLOCK_TEXT: Readonly<Record<ScanLandmarkBlock, string>> = {
  YAW_UNTRUSTED: 'its turn about the up axis cannot be trusted',
  FACING_UNDECIDED: 'which side is its front could not be decided',
  SIZE_MISMATCH: 'its size does not match the declared size',
};
const BLOCKS = Object.keys(BLOCK_TEXT) as ScanLandmarkBlock[];

/**
 * The scan's feet and thin structures as named points. Feet are mirrored into pairs where the mirror image of one lies
 * near another (their mean distance from the centre plane and their mean depth), and a foot near the centre plane is put
 * on it: the blueprint mirrors about x = W/2 and a scan is never quite symmetric. Thin clusters (at most `thin` mm across)
 * are linked from each foot upwards, slice by slice, to the nearest one within `reach` mm.
 */
export function scanLandmarks(measure: ScanMeasureJson, box: BoxMm, options: { thin?: number; reach?: number; pair?: number; centre?: number } = {}): ScanLandmarks {
  const thin = options.thin ?? 50;
  const reach = options.reach ?? 60;
  const pair = options.pair ?? 60;
  const centre = options.centre ?? 30;
  const mid = box.width / 2;
  const notes: string[] = [];
  const wide = Array.isArray(measure.bases) ? measure.bases : [];
  // A file of the older worker has no `landmarksUsable`: it is read as usable, as it always was. Only an explicit false blocks.
  if (measure.landmarksUsable === false) {
    const given = Array.isArray(measure.landmarksBlockedBy) ? measure.landmarksBlockedBy : [];
    const blockedBy = BLOCKS.filter((block) => given.includes(block));
    const why = blockedBy.length ? blockedBy.map((block) => `${block} (${BLOCK_TEXT[block]})`).join(', ') : 'no reason given';
    notes.push(`the scan's feet and legs were not used as landmarks: ${why}; the frame is unmeasured`);
    return { feet: [], chains: [], loose: [], dropped: 0, notes, usable: false, blockedBy, bases: [], baseCount: wide.length };
  }
  const feet = measure.feet.map((foot) => ({ ...foot }));
  // Centre feet on the plane, then pairs.
  for (const foot of feet) {
    if (Math.abs(foot.x - mid) <= centre && foot.x !== mid) {
      notes.push(`${foot.id} moved ${round(mid - foot.x)} mm onto the centre plane x = ${mid}`);
      foot.x = mid;
    }
  }
  const paired = new Set<string>();
  for (const a of feet) {
    if (paired.has(a.id) || a.x === mid) continue;
    const mate = feet
      .filter((b) => b.id !== a.id && !paired.has(b.id) && (b.x - mid) * (a.x - mid) < 0)
      .sort((p, q) => Math.hypot(2 * mid - q.x - a.x, q.z - a.z) - Math.hypot(2 * mid - p.x - a.x, p.z - a.z))[0];
    if (!mate || Math.hypot(2 * mid - mate.x - a.x, mate.z - a.z) > pair) continue;
    const offset = round((Math.abs(a.x - mid) + Math.abs(mate.x - mid)) / 2);
    const z = (a.z + mate.z) / 2;
    notes.push(`${a.id} (${a.x}, ${a.z}) and ${mate.id} (${mate.x}, ${mate.z}) made a mirrored pair: x = ${mid} ± ${round(offset)}, z = ${round(z)}`);
    for (const foot of [a, mate]) {
      foot.x = mid + Math.sign(foot.x - mid) * offset;
      foot.z = round(z);
      paired.add(foot.id);
    }
  }
  const footMarks: Landmark[] = feet.map((foot) => ({
    name: foot.id,
    what: foot.extrapolated ? 'a foot on the floor where the scan lost the leg\'s tip (its leg carried down from the two lowest slices)' : 'a foot: where the scan touches the floor',
    x: round(foot.x),
    y: 0,
    z: round(foot.z),
  }));

  let dropped = 0;
  const levels = measure.slices.map((slice) => {
    const thinOnes = slice.clusters.filter((c) => Math.max(c.sizeX, c.sizeZ) <= thin);
    dropped += slice.clusters.length - thinOnes.length;
    return { y: slice.y, clusters: thinOnes };
  });
  const used = new Set<string>();
  const chains: Chain[] = footMarks.map((foot, i) => {
    const name = `L${i + 1}`;
    const points: Landmark[] = [];
    let last: { x: number; z: number } = foot;
    // One level without a thin cluster (where a rail joins and the cut is wide) is stepped over, with twice the reach.
    let missed = 0;
    for (const level of levels) {
      const next = level.clusters
        .filter((c) => !used.has(c.id))
        .sort((p, q) => Math.hypot(p.x - last.x, p.z - last.z) - Math.hypot(q.x - last.x, q.z - last.z))[0];
      if (!next || Math.hypot(next.x - last.x, next.z - last.z) > reach * (missed + 1)) {
        if (++missed > 1) break;
        continue;
      }
      missed = 0;
      used.add(next.id);
      points.push({ name: `${name}.${level.y}`, what: `the piece the scan traces up from ${foot.name}, where it passes ${level.y} mm`, x: next.x, y: level.y, z: next.z });
      last = next;
    }
    return { name, points };
  });
  const loose: Landmark[] = levels.flatMap((level) =>
    level.clusters.filter((c) => !used.has(c.id)).map((c) => ({ name: c.id, what: `a thin piece the scan cuts at ${level.y} mm (${c.sizeX} × ${c.sizeZ} mm across)`, x: c.x, y: level.y, z: c.z })),
  );
  const bases = wide.map((base) => ({
    name: base.id, what: `a wide floor contact (${round(base.sizeX)} × ${round(base.sizeZ)} mm): the product stands on a base here, not on a leg`,
    x: round(base.x), y: 0, z: round(base.z), sizeX: round(base.sizeX), sizeZ: round(base.sizeZ),
  }));
  return { feet: footMarks, chains, loose, dropped, notes, usable: true, blockedBy: [], bases, baseCount: bases.length };
}

// ---------------------------------------------------------------------------------------------------------------
// Points written as a landmark plus an offset

/**
 * Matched against the trimmed text, with no two `\s*` side by side and no lazy part: linear in the text's length (OC-10a part 8,
 * review minor 5: the earlier form, `\s*` round a lazy name and an optional group, backtracked quadratically on a long run of
 * spaces). A name holds no space, `+`, `(`, so where it ends is decided once.
 */
const POINT = /^([A-Za-z][A-Za-z0-9_.@-]*)(?:\s*([+-])\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\))?$/;
/** The point pattern, for its spec (second review, minor 10: timed on long input without the length guard). */
export const FRAME_POINT_PATTERN = POINT;

/** "F1", "hoop.back-top + (0, -20, 15)" or "L2.120 - (5, 0, 0)" → the point, or an error saying why not. */
export function resolvePoint(text: string, table: ReadonlyMap<string, Mm3>, extra?: (name: string) => Mm3 | undefined): Mm3 | { error: string } {
  if (text.length > FRAME_ANSWER_LIMITS.point) return { error: `a point is at most ${FRAME_ANSWER_LIMITS.point} characters` };
  const match = POINT.exec(text.trim());
  if (!match) return { error: `"${text}" is not a landmark or "landmark + (dx, dy, dz)"` };
  const [, name, sign, dx, dy, dz] = match;
  const base = table.get(name!) ?? extra?.(name!);
  if (!base) return { error: `"${name}" is not a landmark or a joint defined before it` };
  const k = sign === '-' ? -1 : 1;
  return sign ? { x: base.x + k * Number(dx), y: base.y + k * Number(dy), z: base.z + k * Number(dz) } : { ...base };
}

// ---------------------------------------------------------------------------------------------------------------
// The answer: joints and bars

export const FRAME_MIRRORS = ['none', 'x'] as const;
export interface FrameJoint { id: string; at: string }
/** A bend of a bar: where, and the radius of its curve in mm (null: the usual `DEFAULT_BEND`; 0: a sharp, welded corner). */
export interface FrameVia { at: string; bend: number | null }
export interface FrameBar {
  id: string;
  from: string;
  via: FrameVia[];
  to: string;
  mirror: (typeof FRAME_MIRRORS)[number];
  radius: number | null;
  /** A U bar (from, two bends, to) whose two end pieces are equal and square: the program makes it a true rectangle. */
  equalLegs?: boolean;
  /** A straight bar: no bends; any via is dropped and the built bar is checked to be a line. */
  straight?: boolean;
  /**
   * For an equalLegs U bar that starts on a ring: a straight line (another bar's line, from a point through a point)
   * its middle run must meet. The program slides the bar's contact along that ring and sets its drop so the run
   * crosses that line, and names the crossing `<bar>.meet`.
   */
  meets?: { from: string; through: string } | null;
  photos: number[];
  why: string;
}
/** How far from a ring's centre line a `meets` bar may start and still be taken to start on that ring, mm. */
export const MEETS_RING_REACH = 80;
/** The radius of a bent steel bar's curve when the answer gives none, mm. */
export const DEFAULT_BEND = 40;
export interface FrameAnswer {
  topology: string;
  joints: FrameJoint[];
  bars: FrameBar[];
  uncertain: string[];
  /** The model's questions as it wrote them (objects only); `modelQuestionsOf` in `prompts.ts` reads them into questions. */
  questions?: unknown[];
  /** OC-10a part 8 (review, minor 5): bars `frameAnswerOf` did not take, over the answer's bounds; `barsToCylinders` reports them as refused. */
  refused?: RefusedBar[];
}

/**
 * Why a bar (or a joint) of an answer was not built, as a closed code (OC-10a part 8, review minor 8): what the version keeps
 * and the checks see. `why` is the program's sentence for the model's frame fix, which quotes the model's own point text and
 * stays in the call; only `code` and the id are stored.
 */
export type RefusedCode =
  | 'JOINT_NAME' | 'POINT_UNRESOLVED' | 'BAR_CYCLE' | 'BAR_ID' | 'SAME_POINT' | 'TOO_LARGE'
  // Part 8b (`frame-photos.ts`): a bar traced in the photos that the photos do not place.
  | 'ONE_VIEW' | 'VIEWS_DISAGREE' | 'OUTSIDE_BOX' | 'TRACE_INVALID';
export interface RefusedBar { id: string; why: string; code: RefusedCode; /** Second review, minor 4: how many bars one entry stands for (the bars over the limit). */ count?: number }

/** OC-10a part 8 (review, minor 5): the bounds of one answer. Over them a bar is refused (never dropped silently). */
export const FRAME_ANSWER_LIMITS = { bars: 64, joints: 64, vias: 16, point: 200, id: 64 } as const;

/**
 * Second review of part 8 (minor 6): a bar's id as the blueprint will hold the parts made of it. The blueprint lower-cases ids,
 * writes anything but letters, digits, `_` and `-` as `_` and cuts them to 48 characters (`draft.ts` `slug`,
 * `BLUEPRINT_LIMITS.id`); a bar's parts add at most `_bend16` (a bar has at most 16 bends), so a bar id is cut to 41. Two bars
 * are the same bar when these are equal.
 */
export const FRAME_BAR_ID_MAX = 48 - '_bend16'.length;
export function frameBarId(raw: string): string {
  return raw.slice(0, 200).toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, FRAME_BAR_ID_MAX).replace(/_+$/g, '');
}

/** Reads an answer leniently; null when it has no list of bars. Bars over `FRAME_ANSWER_LIMITS` are listed in `refused`. */
export function frameAnswerOf(json: unknown): FrameAnswer | null {
  if (!isObject(json) || !Array.isArray(json.bars)) return null;
  const limits = FRAME_ANSWER_LIMITS;
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  const idOf = (value: unknown) => String(value ?? '').slice(0, limits.id);
  const refused: RefusedBar[] = [];
  // A joint over the bounds is left out: a bar that uses it does not resolve and is refused by `barsToCylinders`.
  const joints = (Array.isArray(json.joints) ? json.joints : []).filter(isObject).slice(0, limits.joints)
    .map((j) => ({ id: idOf(j.id), at: String(j.at ?? '') }))
    .filter((joint) => joint.at.length <= limits.point);
  const bars: FrameBar[] = [];
  const objects = json.bars.filter(isObject);
  // Second review (minor 4): the bars past the limit are one entry, whatever their number, so the fix prompt stays bounded.
  if (objects.length > limits.bars) {
    const over = objects.length - limits.bars;
    refused.push({ id: 'bars_over_limit', why: `the answer has ${objects.length} bars; only the first ${limits.bars} are read, ${over} were not`, code: 'TOO_LARGE', count: over });
  }
  for (const [index, b] of objects.slice(0, limits.bars).entries()) {
    const via = (Array.isArray(b.via) ? b.via : []).flatMap((v): FrameVia[] =>
      typeof v === 'string' ? [{ at: v, bend: null }] : isObject(v) && typeof v.at === 'string' ? [{ at: v.at, bend: typeof v.bend === 'number' && Number.isFinite(v.bend) ? v.bend : null }] : [],
    );
    const bar: FrameBar = {
      id: idOf(b.id),
      from: String(b.from ?? ''),
      via,
      to: String(b.to ?? ''),
      mirror: b.mirror === 'x' ? 'x' : 'none',
      radius: typeof b.radius === 'number' && Number.isFinite(b.radius) ? b.radius : null,
      equalLegs: b.equalLegs === true,
      straight: b.straight === true,
      meets: isObject(b.meets) && typeof b.meets.from === 'string' && typeof b.meets.through === 'string' ? { from: b.meets.from, through: b.meets.through } : null,
      photos: Array.isArray(b.photos) ? b.photos.filter((p): p is number => Number.isInteger(p)).slice(0, 12) : [],
      why: typeof b.why === 'string' ? b.why.slice(0, 500) : '',
    };
    const points = [bar.from, bar.to, ...bar.via.map((v) => v.at), ...(bar.meets ? [bar.meets.from, bar.meets.through] : [])];
    if (bar.via.length > limits.vias || points.some((point) => point.length > limits.point)) {
      refused.push({ id: frameBarId(bar.id) || `bar_${index + 1}`, why: `the bar is over the answer's bounds (${limits.bars} bars, ${limits.vias} bends, ${limits.point} characters a point)`, code: 'TOO_LARGE' });
      continue;
    }
    bars.push(bar);
  }
  return {
    topology: typeof json.topology === 'string' ? json.topology.slice(0, 4000) : '',
    joints, bars,
    uncertain: strings(json.uncertain).slice(0, 10),
    questions: Array.isArray(json.questions) ? json.questions.filter(isObject).slice(0, 10) : [],
    ...(refused.length ? { refused } : {}),
  };
}

export interface FramePolyline { id: string; mirror: 'none' | 'x'; radius: number; points: Mm3[] }

/** The two end pieces of a bar built with equalLegs, mm, and the angle between its middle run and the line joining its ends. */
export interface EqualLegs {
  bar: string;
  first: number;
  last: number;
  runAngle: number;
  squared: boolean;
  /** With `meets`: the hoop angle and drop the program chose, the gap left between the run and the line (mm, 0 when they
   * cross), and where along the run they meet (0 at the hoop end's bend, 1 at the hub end's). */
  fit?: { hoopDeg: number; drop: number; gap: number; along: number } | null;
}

/** How far a bar that must be straight strays from the line between its ends, mm. */
export interface Straightness { bar: string; deviation: number }

/** `<bar>.seg<k>@<t>`: the point a fraction t (0..1) along the k-th straight piece of a bar (1 is from → first bend). */
const SEGMENT_POINT = /^([A-Za-z][A-Za-z0-9_-]*)\.seg(\d+)@(\d*\.?\d+)$/;

/**
 * The corners of a U bar made a true rectangle: the ends `a` and `d` stay, and both bends move to the ends plus one and
 * the same offset, the mean of the two end pieces as given, made square to the line from `a` to `d`. The middle run is
 * then parallel to that line and the two end pieces are equal.
 */
export function rectangleCorners(a: Mm3, b: Mm3, c: Mm3, d: Mm3): { b: Mm3; c: Mm3 } {
  const u = unit(sub(d, a));
  let w = scale3(add(sub(b, a), sub(c, d)), 0.5);
  w = sub(w, scale3(u, dot(w, u)));
  return { b: add(a, w), c: add(d, w) };
}

export interface FrameBuild {
  /** The straight pieces, in the draft's form (mm from the left face, the floor and the back face). */
  cylinders: Json[];
  /** The rounded bends: part rings of the bar's own radius, in the draft's form. */
  rings: Json[];
  /** Every bar as built, its bends sampled along their curves, for the connection check and the map. */
  polylines: FramePolyline[];
  notes: string[];
  /** Bars that could not be built, with why. */
  refused: RefusedBar[];
  /** The U bars built with equalLegs, measured as built. */
  legs: EqualLegs[];
  /** Every bar marked straight, measured as built. */
  straightness: Straightness[];
}

/** The closest points of the line p + s·d (s ≥ 0) and the segment a–b: the gap and where along the segment (0..1). */
export function lineToSegment(p: Mm3, d: Mm3, a: Mm3, b: Mm3): { gap: number; along: number; onLine: Mm3; onSegment: Mm3 } {
  const e = sub(b, a);
  const r = sub(p, a);
  const [aa, bb, cc, dd, ee] = [dot(d, d), dot(d, e), dot(e, e), dot(d, r), dot(e, r)];
  const den = aa * cc - bb * bb;
  // The closest pair of the two infinite lines, then clamped: t onto the segment, s to the line's start.
  let t = Math.max(0, Math.min(1, den > 1e-9 ? (aa * ee - bb * dd) / den : 0));
  const s = Math.max(0, dot(sub(add(a, scale3(e, t)), p), d) / (aa || 1));
  const onLine = add(p, scale3(d, s));
  // And t again for that s.
  t = Math.max(0, Math.min(1, dot(sub(onLine, a), e) / (cc || 1)));
  const onSegment = add(a, scale3(e, t));
  return { gap: length(sub(onLine, onSegment)), along: t, onLine, onSegment };
}

/**
 * The rectangle U bar from a point on the hoop to the hub's ring whose middle run crosses a given line: its hoop contact
 * is slid along the hoop (within `spanDeg` of where it was written) and its drop chosen (20–200 mm, square to the line
 * between its contacts and as near straight down as that allows), so that the run crosses the line about a third to two
 * thirds along. Ties go to the contact and drop nearest to those written.
 */
export function fitArmToLine(hoop: RingGeom, hub: Mm3, wanted: { hoopDeg: number; drop: number }, line: { from: Mm3; dir: Mm3 }, spanDeg = 40): { a: Mm3; b: Mm3; c: Mm3; meet: Mm3; hoopDeg: number; drop: number; gap: number; along: number } {
  const down: Mm3 = { x: 0, y: -1, z: 0 };
  let best: { score: number; a: Mm3; b: Mm3; c: Mm3; meet: Mm3; hoopDeg: number; drop: number; gap: number; along: number } | null = null;
  for (let deg = wanted.hoopDeg - spanDeg; deg <= wanted.hoopDeg + spanDeg; deg += 0.5) {
    const a = geomPoint(hoop, deg);
    const u = unit(sub(hub, a));
    const w = unit(sub(down, scale3(u, dot(down, u))));
    for (let drop = 20; drop <= 200; drop += 2) {
      const [b, c] = [add(a, scale3(w, drop)), add(hub, scale3(w, drop))];
      const hit = lineToSegment(line.from, line.dir, b, c);
      const outside = hit.along < 0.2 ? 0.2 - hit.along : hit.along > 0.8 ? hit.along - 0.8 : 0;
      const score = hit.gap + 200 * outside + 0.05 * Math.abs(drop - wanted.drop) + 0.2 * Math.abs(deg - wanted.hoopDeg);
      if (!best || score < best.score) best = { score, a, b, c, meet: hit.onSegment, hoopDeg: deg, drop, gap: hit.gap, along: hit.along };
    }
  }
  const { score: _score, ...rest } = best!;
  return rest;
}

/** The largest distance of a polyline's points from the straight line through its two ends, mm. */
export function deviationFromLine(points: readonly Mm3[]): number {
  if (points.length < 3) return 0;
  const [a, b] = [points[0]!, points[points.length - 1]!];
  const d = unit(sub(b, a));
  return Math.max(...points.map((p) => length(sub(sub(p, a), scale3(d, dot(sub(p, a), d))))));
}

const sub = (a: Mm3, b: Mm3): Mm3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a: Mm3, b: Mm3): Mm3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale3 = (a: Mm3, k: number): Mm3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const dot = (a: Mm3, b: Mm3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Mm3, b: Mm3): Mm3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const length = (a: Mm3) => Math.hypot(a.x, a.y, a.z);
const unit = (a: Mm3): Mm3 => scale3(a, 1 / (length(a) || 1));
const tenth = (value: number) => Math.round(value * 10) / 10;
const tenthMm = (p: Mm3): Mm3 => ({ x: tenth(p.x), y: tenth(p.y), z: tenth(p.z) });

/**
 * The fillet of a corner: the bar comes in along `d1` to the corner `p` and leaves along `d2`; the curve of radius `r`
 * touches both lines `t` mm from the corner. Null when the corner is nearly straight or the radius is 0 (sharp).
 */
export function fillet(prev: Mm3, p: Mm3, next: Mm3, r: number): { t1: Mm3; t2: Mm3; centre: Mm3; radius: number; turn: number } | null {
  if (!(r > 0)) return null;
  const [in1, out2] = [sub(p, prev), sub(next, p)];
  const [d1, d2] = [unit(in1), unit(out2)];
  const turn = Math.acos(Math.max(-1, Math.min(1, dot(d1, d2))));
  if (turn < (2 * Math.PI) / 180) return null;
  let t = r * Math.tan(turn / 2);
  // A curve never takes more than 45 % of either straight piece next to it, so two curves never overlap.
  const room = 0.45 * Math.min(length(in1), length(out2));
  if (t > room) t = room;
  const radius = t / Math.tan(turn / 2);
  const bisector = unit(sub(d2, d1));
  return { t1: sub(p, scale3(d1, t)), t2: add(p, scale3(d2, t)), centre: add(p, scale3(bisector, radius / Math.cos(turn / 2))), radius, turn };
}

/**
 * Bars → straight cylinders and rounded bends. Joints are resolved in order (each may use the landmarks and the joints
 * before it); each bar is the polyline from, via..., to. At every via point the bar bends round a curve of the via's
 * radius (`DEFAULT_BEND` when it gives none, a sharp corner for 0), built as a part ring of the bar's radius between
 * two straight pieces that end where the curve begins. Ids: `<bar>` for a single piece, else `<bar>_1`, `<bar>_2`... and
 * `<bar>_bend1`... A point within `snap` mm of the centre plane is put on it; a point outside the box is pulled in. A
 * piece that reaches the floor is a leg, any other a frame bar. A mirrored bar that lies on the centre plane is built once.
 */
export function barsToCylinders(answer: Pick<FrameAnswer, 'joints' | 'bars'> & Pick<Partial<FrameAnswer>, 'refused'>, landmarks: readonly Landmark[], box: BoxMm, options: { material: string; radius: number; snap?: number; hoop?: RingGeom | null; rings?: readonly Pick<BuiltRing, 'geom'>[] }): FrameBuild {
  const snap = options.snap ?? 15;
  const mid = box.width / 2;
  const notes: string[] = [];
  // Bars the reader did not take (over the answer's bounds) are refused like the ones that cannot be built.
  const refused: RefusedBar[] = [...(answer.refused ?? [])];
  const table = new Map<string, Mm3>(landmarks.map((l) => [l.name, { x: l.x, y: l.y, z: l.z }]));
  const settle = (p: Mm3, label: string): Mm3 => {
    const out = { ...p };
    if (Math.abs(out.x - mid) <= snap && out.x !== mid) out.x = mid;
    const limits: [keyof Mm3, number][] = [['x', box.width], ['y', box.height], ['z', box.depth]];
    for (const [axis, high] of limits) {
      const clamped = Math.min(high, Math.max(0, out[axis]));
      if (clamped !== out[axis]) {
        notes.push(`${label}: ${axis} ${round(out[axis])} pulled into the box (${round(clamped)})`);
        out[axis] = clamped;
      }
    }
    return roundMm(out);
  };
  for (const joint of answer.joints) {
    if (!joint.id || table.has(joint.id)) {
      refused.push({ id: joint.id, why: joint.id ? 'a joint may not reuse a landmark\'s or another joint\'s name' : 'a joint needs an id', code: 'JOINT_NAME' });
      continue;
    }
    const p = resolvePoint(joint.at, table);
    if ('error' in p) refused.push({ id: joint.id, why: p.error, code: 'POINT_UNRESOLVED' });
    else table.set(joint.id, settle(p, `joint ${joint.id}`));
  }
  const cylinders: Json[] = [];
  const rings: Json[] = [];
  const polylines: FramePolyline[] = [];
  const legs: EqualLegs[] = [];
  const ids = new Set<string>();
  const repeat = { count: 1, step: { x: 0, y: 0, z: 0 } };
  // The corners of every bar built so far, for points written as `<bar>.seg<k>@<t>` (a T-joint on that bar).
  const built = new Map<string, Mm3[]>();
  // Points on built bars: `<bar>.meet` where a fitted U bar's run crosses its line.
  const meets = new Map<string, Mm3>();
  const onBar = (name: string): Mm3 | undefined => {
    // `<name>.m`: the mirror image of a point across the centre plane (for the other side of a mirrored bar).
    if (name.endsWith('.m')) {
      const base = table.get(name.slice(0, -2)) ?? onBar(name.slice(0, -2));
      return base ? { ...base, x: box.width - base.x } : undefined;
    }
    if (meets.has(name)) return meets.get(name);
    const level = /^([A-Za-z][A-Za-z0-9_-]*)\.y(\d+)$/.exec(name);
    if (level) {
      const corners = built.get(level[1]!);
      const y = Number(level[2]);
      if (!corners) return undefined;
      for (let i = 0; i + 1 < corners.length; i++) {
        const [a, b] = [corners[i]!, corners[i + 1]!];
        if ((a.y - y) * (b.y - y) <= 0 && a.y !== b.y) return add(a, scale3(sub(b, a), (y - a.y) / (b.y - a.y)));
      }
      return undefined;
    }
    const m = SEGMENT_POINT.exec(name);
    const corners = m ? built.get(m[1]!) : undefined;
    const k = m ? Number(m[2]) : 0;
    if (!corners || k < 1 || k >= corners.length) return undefined;
    const t = Math.max(0, Math.min(1, Number(m![3])));
    return add(corners[k - 1]!, scale3(sub(corners[k]!, corners[k - 1]!), t));
  };
  /** The bar a point text names (`<bar>.seg..`, `<bar>.y..`, `<bar>.meet`, with or without `.m`), or null. */
  const barOf = (text: string): string | null => {
    const name = (POINT.exec(text) ?? [])[1] ?? '';
    const head = name.split('.')[0]!;
    // A landmark's own name wins: a ring called "rim" has points "rim.centre" whether or not a bar is called "rim" too.
    return name.includes('.') && !table.has(name) && answer.bars.some((other) => other.id === head) ? head : null;
  };
  const waitsFor = (bar: FrameBar): boolean =>
    [bar.from, ...bar.via.map((v) => v.at), bar.to, ...(bar.meets ? [bar.meets.from, bar.meets.through] : [])].some((text) => {
      const other = barOf(text);
      return other !== null && other !== bar.id && !built.has(other);
    });
  // Bars that end on another bar wait until it is built; a bar waiting on one that never comes is refused below.
  const order: FrameBar[] = [];
  let pending = [...answer.bars];
  while (pending.length > 0) {
    const ready = pending.filter((bar) => !waitsFor(bar));
    if (ready.length === 0) break;
    for (const bar of ready) {
      order.push(bar);
      built.set(bar.id, []);
    }
    pending = pending.filter((bar) => !ready.includes(bar));
  }
  built.clear();
  for (const bar of pending) refused.push({ id: frameBarId(bar.id), why: 'it ends on a bar that waits on it in turn', code: 'BAR_CYCLE' });
  for (const bar of order) {
    // Review of part 8 (minor 6): the parts are named as the blueprint will name them (`frameBarId`), and two bars whose ids
    // are one there ("Leg" and "leg", or ids that differ only past the blueprint's length) are refused, never renamed silently.
    // Points keep naming bars by the id the model wrote (`built` below).
    const id = frameBarId(bar.id);
    if (!id || ids.has(id)) {
      refused.push({ id: id || 'bar', why: id ? `two bars share the id ${id} once it is written as the program writes ids (lower case, letters, digits, _ and -, at most ${FRAME_BAR_ID_MAX})` : 'a bar needs an id', code: 'BAR_ID' });
      continue;
    }
    ids.add(id);
    if (bar.straight && bar.via.length > 0) notes.push(`bar ${bar.id}: straight, so its ${bar.via.length} bend(s) were dropped`);
    const texts = [{ at: bar.from, bend: 0 }, ...(bar.straight ? [] : bar.via), { at: bar.to, bend: 0 }];
    const resolved = texts.map((v) => resolvePoint(v.at, table, onBar));
    const error = resolved.find((p): p is { error: string } => 'error' in p);
    if (error) {
      refused.push({ id, why: error.error, code: 'POINT_UNRESOLVED' });
      continue;
    }
    const all = (resolved as Mm3[]).map((p, i) => ({ p: settle(p, `bar ${bar.id} point ${i}`), bend: texts[i]!.bend }));
    if (bar.equalLegs) {
      let fit: EqualLegs['fit'] = null;
      // The ring the bar starts on: the one whose centre line is nearest its start, when that is near enough to be meant.
      const fitRings = options.rings?.map((ring) => ring.geom) ?? (options.hoop ? [options.hoop] : []);
      if (all.length === 4 && bar.meets) {
        const [from, through] = [resolvePoint(bar.meets.from, table, onBar), resolvePoint(bar.meets.through, table, onBar)];
        let onRing: { ring: RingGeom; deg: number; dist: number } | null = null;
        for (const ring of fitRings) {
          for (let deg = 0; deg < 360; deg += 0.5) {
            const dist = length(sub(geomPoint(ring, deg), all[0]!.p));
            if (!onRing || dist < onRing.dist) onRing = { ring, deg, dist };
          }
        }
        if ('error' in from || 'error' in through) notes.push(`bar ${bar.id}: the line it meets does not resolve: left unfitted`);
        else if (!onRing || onRing.dist > MEETS_RING_REACH) notes.push(`bar ${bar.id}: it does not start on a ring, so it cannot be slid to meet its line: left unfitted`);
        else {
          // Where it was written: the ring angle nearest its start, and the length of its first piece.
          const drop = length(sub(all[1]!.p, all[0]!.p));
          const f = fitArmToLine(onRing.ring, all[3]!.p, { hoopDeg: onRing.deg, drop }, { from, dir: unit(sub(through, from)) });
          all[0] = { ...all[0]!, p: settle(f.a, `bar ${bar.id} ring contact`) };
          all[1] = { ...all[1]!, p: settle(f.b, `bar ${bar.id} first bend`) };
          all[2] = { ...all[2]!, p: settle(f.c, `bar ${bar.id} second bend`) };
          meets.set(`${bar.id}.meet`, tenthMm(f.meet));
          fit = { hoopDeg: tenth(f.hoopDeg), drop: f.drop, gap: tenth(f.gap), along: Math.round(f.along * 100) / 100 };
          if (f.gap > 2) notes.push(`bar ${bar.id}: its run cannot cross the line it meets: ${tenth(f.gap)} mm short at the best ring contact`);
        }
      }
      if (all.length === 4) {
        const square = fit ? { b: all[1]!.p, c: all[2]!.p } : rectangleCorners(all[0]!.p, all[1]!.p, all[2]!.p, all[3]!.p);
        all[1] = { ...all[1]!, p: settle(square.b, `bar ${bar.id} first bend`) };
        all[2] = { ...all[2]!, p: settle(square.c, `bar ${bar.id} second bend`) };
        const [first, last] = [length(sub(all[1]!.p, all[0]!.p)), length(sub(all[3]!.p, all[2]!.p))];
        const run = unit(sub(all[2]!.p, all[1]!.p));
        const ends = unit(sub(all[3]!.p, all[0]!.p));
        const runAngle = (Math.acos(Math.max(-1, Math.min(1, Math.abs(dot(run, ends))))) * 180) / Math.PI;
        legs.push({ bar: id, first: tenth(first), last: tenth(last), runAngle: tenth(runAngle), squared: true, fit });
      } else {
        notes.push(`bar ${bar.id}: equalLegs needs exactly two bends (from, two vias, to); it has ${all.length - 2}: left as written`);
        legs.push({ bar: id, first: 0, last: 0, runAngle: 0, squared: false });
      }
    }
    const corners = all.filter((c, i) => i === 0 || length(sub(c.p, all[i - 1]!.p)) >= 1);
    if (corners.length < 2) {
      refused.push({ id, why: 'its ends are the same point', code: 'SAME_POINT' });
      continue;
    }
    built.set(bar.id, corners.map((c) => c.p));
    let mirror = bar.mirror;
    if (mirror === 'x' && corners.every((c) => c.p.x === mid)) {
      notes.push(`bar ${bar.id}: mirrored, but it lies on the centre plane: built once`);
      mirror = 'none';
    }
    const radius = Math.max(3, Math.min(20, round(bar.radius ?? options.radius)));
    // Straight pieces run from `cursor` to the next corner, or to where the next corner's curve begins.
    const pieces: [Mm3, Mm3][] = [];
    const sampled: Mm3[] = [corners[0]!.p];
    const bends: Json[] = [];
    let cursor = corners[0]!.p;
    for (let i = 1; i + 1 < corners.length; i++) {
      const wanted = corners[i]!.bend ?? DEFAULT_BEND;
      if (wanted > 0 && wanted < 2 * radius) notes.push(`bar ${bar.id} bend ${i}: a curve of ${wanted} mm is too tight for a bar of ${radius} mm: sharp`);
      const curve = wanted >= 2 * radius ? fillet(corners[i - 1]!.p, corners[i]!.p, corners[i + 1]!.p, wanted) : null;
      if (!curve || curve.radius < 2 * radius) {
        pieces.push([cursor, corners[i]!.p]);
        sampled.push(corners[i]!.p);
        cursor = corners[i]!.p;
        continue;
      }
      if (curve.radius < wanted - 0.5) notes.push(`bar ${bar.id} bend ${i}: curve ${wanted} mm made ${round(curve.radius)} mm to fit its straight pieces`);
      const [a, b] = [sub(curve.t1, curve.centre), sub(curve.t2, curve.centre)];
      const n = unit(cross(a, b));
      const normal = { x: Math.round(n.x * 1000), y: Math.round(n.y * 1000), z: Math.round(n.z * 1000) };
      const axes = planeAxes([normal.x, normal.y, normal.z])!;
      const [u, v] = [toMm3(axes.u), toMm3(axes.v)];
      const angle = (w: Mm3) => (Math.atan2(dot(w, v), dot(w, u)) * 180) / Math.PI;
      const start = angle(a);
      const sweep = (((angle(b) - start) % 360) + 360) % 360;
      bends.push({
        id: `${id}_bend${bends.length + 1}`,
        role: 'frame',
        centre: tenthMm(curve.centre),
        normal,
        radius: tenth(curve.radius),
        tube: radius,
        ellipse: 1,
        arcStart: tenth(start),
        arcEnd: tenth(start + sweep),
        material: options.material,
        mirror,
        repeat,
      });
      pieces.push([cursor, tenthMm(curve.t1)]);
      const steps = Math.max(2, Math.ceil(sweep / 15));
      for (let k = 0; k <= steps; k++) {
        const phi = ((start + (sweep * k) / steps) * Math.PI) / 180;
        sampled.push(add(curve.centre, add(scale3(u, curve.radius * Math.cos(phi)), scale3(v, curve.radius * Math.sin(phi)))));
      }
      cursor = tenthMm(curve.t2);
    }
    pieces.push([cursor, corners[corners.length - 1]!.p]);
    sampled.push(corners[corners.length - 1]!.p);
    const pairs = pieces.filter(([from, to]) => length(sub(to, from)) >= 0.5);
    polylines.push({ id, mirror, radius, points: sampled });
    pairs.forEach(([from, to], i) => {
      cylinders.push({
        id: pairs.length === 1 ? id : `${id}_${i + 1}`,
        role: Math.min(from.y, to.y) <= 20 ? 'leg' : 'frame',
        section: 'round',
        from,
        to,
        radiusFrom: radius,
        radiusTo: radius,
        material: options.material,
        mirror,
        repeat,
      });
    });
    rings.push(...bends);
  }
  const straightness = polylines.filter((line) => answer.bars.find((b) => frameBarId(b.id) === line.id)?.straight).map((line) => ({ bar: line.id, deviation: tenth(deviationFromLine(line.points)) }));
  return { cylinders, rings, polylines, notes, refused, legs, straightness };
}

// ---------------------------------------------------------------------------------------------------------------
// The connection check (plan rule 19: checked in code, not by the model that wrote the bars)

export interface EndCheck {
  bar: string;
  end: 'from' | 'to';
  point: Mm3;
  /** What the end touches (floor, hub, hoop, bar <id>), or null when it touches nothing within the tolerance. */
  touches: string | null;
  /** The nearest thing and the gap to it, mm (surface to surface; 0 when they overlap). */
  nearest: string;
  gap: number;
  /** Why an end that touches something is still wrong: it ends in the hub's open centre, or meets another bar there. */
  problem: string | null;
}

const segmentDistance = (p: Mm3, a: Mm3, b: Mm3): number => {
  const ab = sub(b, a);
  const k = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  return length(sub(p, add(a, scale3(ab, k))));
};
const ringDistance = (p: Mm3, ring: RingGeom): number => {
  let best = Infinity;
  const pts = Array.from({ length: 721 }, (_, i) => geomPoint(ring, i / 2));
  for (let i = 0; i + 1 < pts.length; i++) best = Math.min(best, segmentDistance(p, pts[i]!, pts[i + 1]!));
  return best;
};

/** The distance from a point to a box, mm (0 inside it). */
const boxDistance = (p: Mm3, min: Mm3, max: Mm3): number =>
  Math.hypot(Math.max(min.x - p.x, 0, p.x - max.x), Math.max(min.y - p.y, 0, p.y - max.y), Math.max(min.z - p.z, 0, p.z - max.z));
/** The distance from a point to the flat round or oval panel that fills a ring, mm (its plane; 0 on it). */
const discDistance = (p: Mm3, ring: RingGeom): number => {
  const d = sub(p, ring.centre);
  const [a, b] = [dot(d, ring.u), dot(d, ring.v)];
  const h = dot(d, unit(cross(ring.u, ring.v)));
  const s = Math.hypot(a / (ring.radius || 1), b / (ring.radiusV || 1));
  return s <= 1 ? Math.abs(h) : Math.hypot(a - a / s, b - b / s, h);
};

/** What a bar may end on, beside the floor and other bars. */
export interface FrameSupports {
  /** The chair the spike measured: its hoop and its hub. Read only when `rings` is absent. */
  hoop?: RingGeom | null;
  hub?: RingGeom | null;
  /** Every ring of the model as built (`DraftGeometry.rings`). */
  rings?: readonly BuiltRing[];
  /** Every solid part of the model as built (`DraftGeometry.solids`). */
  solids?: readonly BuiltSolid[];
}

export interface ConnectionCheck {
  ends: EndCheck[];
  dangling: EndCheck[];
  /** The bars that touch the (first) hub ring, each side of a mirrored bar counted. */
  hubBars: string[];
  /** Per ring name, the bars that touch its tube anywhere along them, each side of a mirrored bar counted. */
  ringBars: Record<string, string[]>;
  /** The bars that reach the floor, each side of a mirrored bar counted: the legs as built. */
  legs: string[];
}

/**
 * Every end of every bar must touch what holds it: the floor, a ring's tube, a solid panel that fills a ring, a solid
 * part or another bar (its mirror twin included). A bar's end touches when the gap between their surfaces is at most
 * `tolerance` mm. Mirrored bars are symmetric, so the ends of the built side are checked against every bar, both sides.
 * A small ring where cords meet (kind `hub`) is held at its rim: an end in its open middle, or two bars' ends on one
 * spot of it, is a fault though it touches.
 *
 * With `{ hoop, hub }` alone (the spike's chair) the two rings are called "hoop" and "hub ring", as they always were;
 * with `rings` each is called `ring <name>` and a solid part `part <name>`.
 */
export function checkConnections(polylines: readonly FramePolyline[], geometry: FrameSupports, box: BoxMm, tolerance = 10): ConnectionCheck {
  const mirrorOf = (p: Mm3): Mm3 => ({ ...p, x: box.width - p.x });
  const copies = polylines.flatMap((line) => [
    { id: line.id, label: `bar ${line.id}`, radius: line.radius, points: line.points },
    ...(line.mirror === 'x' ? [{ id: line.id, label: `bar ${line.id} (mirror)`, radius: line.radius, points: line.points.map(mirrorOf) }] : []),
  ]);
  const legacy = geometry.rings === undefined;
  const rings: { name: string; label: string; geom: RingGeom; hole: boolean; solid: boolean }[] = legacy
    ? [
        ...(geometry.hub ? [{ name: 'hub', label: 'hub ring', geom: geometry.hub, hole: true, solid: false }] : []),
        ...(geometry.hoop ? [{ name: 'hoop', label: 'hoop', geom: geometry.hoop, hole: false, solid: false }] : []),
      ]
    : geometry.rings!.map((ring) => ({ name: ring.name, label: `ring ${ring.name}`, geom: ring.geom, hole: ring.kind === 'hub', solid: ring.filled === 'solid' }));
  const holes = rings.filter((ring) => ring.hole);
  const ends: EndCheck[] = [];
  for (const line of polylines) {
    for (const end of ['from', 'to'] as const) {
      const point = end === 'from' ? line.points[0]! : line.points[line.points.length - 1]!;
      const gaps: { what: string; gap: number }[] = [{ what: 'floor', gap: Math.max(0, point.y - line.radius) }];
      for (const ring of rings) {
        const reach = ring.solid ? Math.min(ringDistance(point, ring.geom), discDistance(point, ring.geom)) : ringDistance(point, ring.geom);
        gaps.push({ what: ring.label, gap: Math.max(0, reach - ring.geom.tube - line.radius) });
      }
      for (const solid of geometry.solids ?? []) gaps.push({ what: `part ${solid.name}`, gap: Math.max(0, boxDistance(point, solid.min, solid.max) - line.radius) });
      for (const other of copies) {
        if (other.label === `bar ${line.id}`) continue;
        let d = Infinity;
        for (let i = 0; i + 1 < other.points.length; i++) d = Math.min(d, segmentDistance(point, other.points[i]!, other.points[i + 1]!));
        gaps.push({ what: other.label, gap: Math.max(0, d - line.radius - other.radius) });
      }
      const nearest = gaps.reduce((best, g) => (g.gap < best.gap ? g : best));
      // An end inside such a ring's hole, nearer its centre than its tube, is not on the ring whatever else it touches.
      const inHole = holes.find((ring) => length(sub(point, ring.geom.centre)) < ring.geom.radius - ring.geom.tube - line.radius);
      ends.push({
        bar: line.id, end, point: roundMm(point), touches: nearest.gap <= tolerance ? nearest.what : null, nearest: nearest.what, gap: round(nearest.gap),
        problem: !inHole ? null : legacy ? 'it ends in the open centre of the hub; it must end on the hub\'s ring' : `it ends in the open middle of ring ${inHole.name}; it must end on that ring's tube`,
      });
    }
  }
  // Bars that hold such a ring touch it each at its own place, not each other.
  for (const ring of holes) {
    const atRing = ends.filter((e) => e.touches !== null && e.problem === null && ringDistance(e.point, ring.geom) - ring.geom.tube <= tolerance + 20);
    for (const e of atRing) {
      const radius = polylines.find((l) => l.id === e.bar)!.radius;
      const other = atRing.find((o) => o !== e && o.bar !== e.bar && length(sub(o.point, e.point)) < radius + polylines.find((l) => l.id === o.bar)!.radius + tolerance);
      if (other) e.problem = legacy ? `it meets the end of ${other.bar} at the hub; each bar touches the hub's ring at its own side` : `it meets the end of ${other.bar} on ring ${ring.name}; each bar touches that ring at its own place`;
    }
  }
  // Which bars touch a ring's tube anywhere along them (an end on it, or a bar that passes it): each side of a mirrored
  // bar counts as a bar of its own, as it is one in steel.
  const ringBars: Record<string, string[]> = {};
  for (const ring of rings) {
    const ringPts = Array.from({ length: 73 }, (_, i) => geomPoint(ring.geom, i * 5));
    const touching: string[] = [];
    for (const copy of copies) {
      let d = Infinity;
      for (const q of ringPts) for (let i = 0; i + 1 < copy.points.length; i++) d = Math.min(d, segmentDistance(q, copy.points[i]!, copy.points[i + 1]!));
      if (d - ring.geom.tube - copy.radius <= tolerance) touching.push(copy.label.replace(/^bar /, ''));
    }
    ringBars[ring.name] = touching;
  }
  const legs = copies.filter((copy) => Math.min(...copy.points.map((p) => p.y)) - copy.radius <= tolerance).map((copy) => copy.label.replace(/^bar /, ''));
  return { ends, dangling: ends.filter((e) => e.touches === null || e.problem !== null), hubBars: holes[0] ? ringBars[holes[0].name]! : [], ringBars, legs };
}

// ---------------------------------------------------------------------------------------------------------------
// The draft's frame

const FRAME_ROLES = new Set(['leg', 'frame']);

/** The ids of the draft's materials whose preset is a metal: the frame's. */
export function metalMaterials(draft: unknown): Set<string> {
  const materials = isObject(draft) && Array.isArray(draft.materials) ? draft.materials.filter(isObject) : [];
  return new Set(materials.filter((m) => typeof m.preset === 'string' && m.preset.startsWith('metal')).map((m) => String(m.id)));
}

/** A part of the frame: a box or a cylinder whose role is leg or frame and whose material is a metal. A rope-wrapped hoop is not. */
const isFramePart = (part: unknown, metals: ReadonlySet<string>): boolean =>
  isObject(part) && FRAME_ROLES.has(String(part.role)) && metals.has(String(part.material));

/**
 * OC-10a part 9: the ids of the draft's frame parts (`isFramePart`: boxes, cylinders and rings of role leg or frame in a
 * metal), the parts a FRAME round is for and a PARTS round must leave alone (`round-checks.ts`).
 */
export function framePartIds(draft: unknown): string[] {
  const metals = metalMaterials(draft);
  const ids: string[] = [];
  for (const list of ['boxes', 'cylinders', 'rings'] as const) {
    const parts = isObject(draft) && Array.isArray(draft[list]) ? (draft[list] as unknown[]) : [];
    for (const part of parts) if (isFramePart(part, metals) && typeof (part as Json).id === 'string') ids.push(String((part as Json).id));
  }
  return ids;
}

/** The frame's material id and its usual bar radius in the draft (the median of its cylinders), with fallbacks. */
export function frameStyle(draft: unknown): { material: string | null; radius: number } {
  const metals = metalMaterials(draft);
  const cylinders = (isObject(draft) && Array.isArray(draft.cylinders) ? draft.cylinders : []).filter((c) => isFramePart(c, metals)) as Json[];
  const radii = cylinders.map((c) => num(c.radiusFrom)).filter((r) => r > 0).sort((a, b) => a - b);
  const counts = new Map<string, number>();
  for (const c of cylinders) counts.set(String(c.material), (counts.get(String(c.material)) ?? 0) + 1);
  const material = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? [...metals][0] ?? null;
  return { material, radius: radii.length ? radii[Math.floor(radii.length / 2)]! : 7 };
}

/**
 * The draft with its frame replaced: every box, cylinder and ring of the frame (see `isFramePart`: a rope hoop is not)
 * is removed and `cylinders` and `rings` (the bends) are added. Panels, fronts, materials and every other part stay.
 */
export function replaceFrame(draft: unknown, cylinders: readonly Json[], rings: readonly Json[] = []): { draft: Json; removed: string[] } {
  if (!isObject(draft)) throw new Error('the draft is not an object');
  const metals = metalMaterials(draft);
  const removed: string[] = [];
  const keep = (list: unknown): Json[] =>
    (Array.isArray(list) ? list : []).filter((part) => {
      if (!isFramePart(part, metals)) return true;
      removed.push(String((part as Json).id));
      return false;
    }) as Json[];
  return { draft: { ...draft, boxes: keep(draft.boxes), cylinders: [...keep(draft.cylinders), ...cylinders], rings: [...keep(draft.rings), ...rings] }, removed };
}

// ---------------------------------------------------------------------------------------------------------------
// The map of the landmarks

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A drawing of the landmarks in three straight views of the declared box, each `cell` px: from the left side (front
 * on the right), from behind (the left face on the right), and from above (front at the bottom). The model's rings and
 * solid parts are drawn grey (a small ring where cords meet gold), the pieces the scan traces blue, its feet red, its
 * wide floor contacts as red outlines, the bars (when given) black, and the points worth a name are labelled. SVG text,
 * for sharp to rasterise. `rings` and `solids` are `DraftGeometry`'s; `hoop` and `hub` alone draw the spike's chair.
 */
export function landmarkMapSvg(input: { box: BoxMm; hoop?: RingGeom | null; hub?: RingGeom | null; rings?: readonly BuiltRing[]; solids?: readonly BuiltSolid[]; bases?: ScanLandmarks['bases']; landmarks: readonly Landmark[]; chains: readonly Chain[]; bars?: FrameBuild['polylines']; title: string }, cell = 560): string {
  const { box } = input;
  const pad = 40;
  const span = Math.max(box.width, box.depth, box.height);
  const scale = (cell - 2 * pad) / span;
  type View = { name: string; px: (p: Mm3) => [number, number] };
  const views: View[] = [
    { name: 'from the left side (front on the right)', px: (p) => [pad + (p.z) * scale, cell - pad - p.y * scale] },
    { name: 'from behind (left face on the right)', px: (p) => [pad + (box.width - p.x) * scale, cell - pad - p.y * scale] },
    { name: 'from above (front at the bottom)', px: (p) => [pad + p.x * scale, pad + p.z * scale] },
  ];
  const drawn: { geom: RingGeom; hub: boolean }[] = input.rings
    ? input.rings.map((ring) => ({ geom: ring.geom, hub: ring.kind === 'hub' }))
    : [...(input.hoop ? [{ geom: input.hoop, hub: false }] : []), ...(input.hub ? [{ geom: input.hub, hub: true }] : [])];
  const outlines = drawn.map((ring) => ({ hub: ring.hub, points: Array.from({ length: 73 }, (_, i) => geomPoint(ring.geom, i * 5)) }));
  const hubNames = new Set((input.rings ?? []).filter((ring) => ring.kind === 'hub').map((ring) => ring.name));
  const mirrorOf = (p: Mm3): Mm3 => ({ ...p, x: box.width - p.x });
  const parts: string[] = [];
  views.forEach((view, v) => {
    const ox = v * cell;
    const line = (points: Mm3[], colour: string, width: number) =>
      `<polyline fill="none" stroke="${colour}" stroke-width="${width}" points="${points.map((p) => view.px(p).map((n, k) => (k === 0 ? n + ox : n).toFixed(1)).join(',')).join(' ')}"/>`;
    /** A box as its outline in this view: the rectangle of its two corners. */
    const rect = (min: Mm3, max: Mm3, colour: string, width: number) => {
      const [a, b] = [view.px(min), view.px(max)];
      return `<rect x="${(Math.min(a[0], b[0]) + ox).toFixed(1)}" y="${Math.min(a[1], b[1]).toFixed(1)}" width="${Math.abs(a[0] - b[0]).toFixed(1)}" height="${Math.abs(a[1] - b[1]).toFixed(1)}" fill="none" stroke="${colour}" stroke-width="${width}"/>`;
    };
    parts.push(`<rect x="${ox}" y="0" width="${cell}" height="${cell}" fill="#fff" stroke="#ccc"/>`);
    parts.push(`<text x="${ox + 10}" y="22" font-size="15" font-family="Helvetica, Arial" fill="#333">${escapeXml(view.name)}</text>`);
    parts.push(line([{ x: 0, y: 0, z: 0 }, { x: box.width, y: 0, z: 0 }, { x: box.width, y: 0, z: box.depth }, { x: 0, y: 0, z: box.depth }, { x: 0, y: 0, z: 0 }].map((p) => p), '#ddd', 1));
    for (const solid of input.solids ?? []) parts.push(rect(solid.min, solid.max, '#999', 2));
    for (const base of input.bases ?? []) parts.push(rect({ x: base.x - base.sizeX / 2, y: 0, z: base.z - base.sizeZ / 2 }, { x: base.x + base.sizeX / 2, y: 0, z: base.z + base.sizeZ / 2 }, '#d22', 2));
    for (const ring of outlines) parts.push(line(ring.points, ring.hub ? '#b8860b' : '#999', 3));
    for (const chain of input.chains) if (chain.points.length > 1) parts.push(line(chain.points, '#2a6fdb', 2));
    for (const bar of input.bars ?? []) {
      parts.push(line(bar.points, '#111', 4));
      if (bar.mirror === 'x') parts.push(line(bar.points.map(mirrorOf), '#111', 4));
    }
    for (const mark of input.landmarks) {
      const [x, y] = view.px(mark);
      const foot = /^[FB]\d+$/.test(mark.name);
      const onRing = /^(.*)@(\d+)$/.exec(mark.name);
      const hubMark = mark.name === 'hub' || mark.name.startsWith('hubring@') || (onRing !== null && hubNames.has(onRing[1]!));
      const ringMark = !hubMark && (mark.name.startsWith('hoop') || onRing !== null || mark.name.endsWith('.centre'));
      const partMark = /\.(under|top)(\.|$)/.test(mark.name);
      // Chain points other than every second level, and most of a ring's points, stay unlabelled: the drawing would be unreadable.
      const level = /^L\d+\.(\d+)$/.exec(mark.name);
      const label = foot || mark.name.startsWith('hoop') || /^hubring@(0|180)$/.test(mark.name)
        || (onRing !== null && Number(onRing[2]) % (hubMark ? 180 : 90) === 0)
        || /\.under$/.test(mark.name)
        || (level !== null && (Number(level[1]) - 40) % 80 === 0);
      parts.push(`<circle cx="${(x + ox).toFixed(1)}" cy="${y.toFixed(1)}" r="${foot ? 6 : hubMark ? 2.5 : 3.5}" fill="${foot ? '#d22' : ringMark || partMark ? '#777' : hubMark ? '#b8860b' : '#2a6fdb'}"/>`);
      if (label) parts.push(`<text x="${(x + ox + 6).toFixed(1)}" y="${(y - 5).toFixed(1)}" font-size="11" font-family="Helvetica, Arial" fill="#222">${escapeXml(mark.name)}</text>`);
    }
  });
  const height = cell + 30;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${cell * 3}" height="${height}"><rect width="100%" height="100%" fill="#fff"/>${parts.join('')}<text x="10" y="${cell + 22}" font-size="14" font-family="Helvetica, Arial" fill="#333">${escapeXml(input.title)}</text></svg>`;
}

/**
 * What the person who knows the product states about the frame as numbers, checked against what was built (spec D6:
 * a correction's `counts`). `hubRingBars` is the spike's first form of `ringBars` for the one hub of its chair.
 */
export interface StatedCounts {
  /** How many bars reach the floor, each side of a mirrored bar counted. */
  legs?: number;
  /** Per ring name (as in the landmarks), how many bars touch that ring. */
  ringBars?: Record<string, number>;
  hubRingBars?: number;
  /** Bars (by id) stated to be straight: each must be built and stray from a line by at most 2 mm. */
  straightBars?: string[];
}

/** Reads `counts` of a feedback file leniently: only whole, non-negative numbers are kept. */
export function statedCountsOf(json: unknown): StatedCounts {
  const counts = isObject(json) && isObject(json.counts) ? json.counts : {};
  const whole = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined);
  const hubRingBars = whole(counts.hubRingBars);
  const legs = whole(counts.legs);
  const ringBars = Object.fromEntries(Object.entries(isObject(counts.ringBars) ? counts.ringBars : {}).flatMap(([name, value]) => (whole(value) === undefined ? [] : [[name, whole(value)!]])));
  const straightBars = Array.isArray(counts.straightBars) ? counts.straightBars.filter((id): id is string => typeof id === 'string' && id !== '') : [];
  return {
    ...(legs === undefined ? {} : { legs }),
    ...(Object.keys(ringBars).length ? { ringBars } : {}),
    ...(hubRingBars === undefined ? {} : { hubRingBars }),
    ...(straightBars.length ? { straightBars } : {}),
  };
}

/**
 * What differs from the stated counts, one sentence each; empty when everything matches. `counted` is what
 * `checkConnections` found (its `legs` and `ringBars`); without it only the straight bars and the spike's hub count are held.
 */
export function countProblems(hubBars: readonly string[], stated: StatedCounts, polylines: readonly FramePolyline[] = [], counted?: Pick<ConnectionCheck, 'legs' | 'ringBars'>): string[] {
  const out: string[] = [];
  for (const id of stated.straightBars ?? []) {
    const line = polylines.find((l) => l.id === id || l.id === frameBarId(id));
    if (!line) out.push(`there is no bar ${id}; ${id} is stated to be one straight bar`);
    else if (deviationFromLine(line.points) > 2) out.push(`${id} is not straight: it strays ${round(deviationFromLine(line.points))} mm from the line between its ends; it is stated to be one straight bar with no bend`);
  }
  if (stated.hubRingBars !== undefined && hubBars.length !== stated.hubRingBars)
    out.push(`${hubBars.length} bars touch the hub's ring (${hubBars.join(', ') || 'none'}); the stated count is exactly ${stated.hubRingBars}`);
  if (counted) {
    if (stated.legs !== undefined && counted.legs.length !== stated.legs)
      out.push(`${counted.legs.length} bars reach the floor (${counted.legs.join(', ') || 'none'}); the stated count of legs is exactly ${stated.legs}`);
    for (const [name, count] of Object.entries(stated.ringBars ?? {})) {
      const touching = counted.ringBars[name];
      if (!touching) out.push(`there is no ring ${name} to count bars on; ${count} bars are stated to touch it`);
      else if (touching.length !== count) out.push(`${touching.length} bars touch ring ${name} (${touching.join(', ') || 'none'}); the stated count is exactly ${count}`);
    }
  }
  return out;
}

/** D4: a frame is made of bars no thicker than this (radius, mm); thicker legs are solid parts and stay as drafted. */
export const FRAME_BAR_RADIUS_MAX = 15;
/** D4: a scan that shows fewer feet than this measures no frame. */
export const FRAME_MIN_FEET = 3;
export type FrameLayerSkip = 'NO_FRAME' | 'BAR_TOO_THICK' | 'NO_SCAN' | 'LANDMARKS_BLOCKED' | 'FEW_FEET';

/**
 * D4's frame layer condition: the draft has frame parts made of thin bars, and a scan whose landmarks may be used shows
 * at least three feet. `run`: the frame call is worth making. Otherwise `skip` says why, and `unmeasured` whether the
 * draft has a frame that therefore stays as drafted (`FRAME_UNMEASURED`); a draft without a frame has nothing to measure.
 * `scan` is null when the product has no scan or it could not be read.
 */
export function frameLayerCondition(draft: unknown, scan: Pick<ScanLandmarks, 'usable' | 'feet'> | null): { run: boolean; skip: FrameLayerSkip | null; unmeasured: boolean } {
  const style = frameStyle(draft);
  const hasFrameCylinder = (isObject(draft) && Array.isArray(draft.cylinders) ? draft.cylinders : []).some((c) => isFramePart(c, metalMaterials(draft)));
  if (style.material === null || !hasFrameCylinder) return { run: false, skip: 'NO_FRAME', unmeasured: false };
  if (style.radius > FRAME_BAR_RADIUS_MAX) return { run: false, skip: 'BAR_TOO_THICK', unmeasured: false };
  if (scan === null) return { run: false, skip: 'NO_SCAN', unmeasured: true };
  if (!scan.usable) return { run: false, skip: 'LANDMARKS_BLOCKED', unmeasured: true };
  if (scan.feet.length < FRAME_MIN_FEET) return { run: false, skip: 'FEW_FEET', unmeasured: true };
  return { run: true, skip: null, unmeasured: false };
}
