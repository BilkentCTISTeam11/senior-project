/**
 * OC-30 step 5 (`sc-5b`): the attributes the review's closed questions ask about (`review-questions.ts`), measured on a build, and
 * their comparison with the photos' answers. The answers come from the photos alone; nothing here sees a photo. An answer
 * contradicts the build only where the reading lies clearly outside it; a reading that cannot be made compares nothing.
 *
 * What is what is found by geometry (the BACK: the surface seen from the front above the seat and behind its middle; the
 * SIDES: what stands beyond the seat's edges; the BODY's zone; the largest horizontal part). Only the seat, legs, leaves, handles
 * and face features go by the words of part names, and a name that is not there reads nothing.
 *
 * Axes are the script's (mm, X width with the centre at 0, Y depth with the front at −y, Z up). Pure: no I/O.
 */
import { buildMaps, MAP_BUDGET_MS, mapAt, mapLine, type BuildMaps, type MapLine } from './agent-maps';
import { hitsAlong, type PartMesh } from './agent-thickness';
import { CANNOT_TELL, NONE, type ReviewAnswer, type ReviewQuestionId } from './review-questions';

/** The comparison bands (OC-30 S5.3), fixed before any answer was scored. Degrees, mm, or shares. */
export const BANDS = {
  backLean: { upright: [-5, 5], slight: [1, 11], clear: [6, 20], strong: [12, 90], forward: [-90, 0] } as Readonly<Record<string, readonly [number, number]>>,
  sideUprightDeg: 6, sideLeanDeg: 1.5, legVerticalDeg: 5, legLeanDeg: 1.5,
  frontBow: { straight: 0.04, bowed: 0.01 }, backBow: { straight: 0.05, gentle: 0.01, wraps: 0.05 }, backCurve: { straight: 0.04, curved: 0.01 },
  bodyWidth: { constant: 0.06, named: 0.01 },
  grooveMm: 3, grooveWidthMm: 60, ribMm: 1.5, ribsMany: 8, ribsFew: 4,
  sidesDiffer: { mm: 10, same: 0.03, different: 0.005 }, sideThickness: { points: 4, share: 0.35 }, sideStep: { unbroken: 15, stepped: 5 },
  seatGapMm: { mattress: 15, other: 5, gap: 0.5 }, seatFrontMm: { flush: 40, other: 5 },
  ledgeMm: { plain: 20, stepped: 5, backStepped: 8 }, reliefMm: 1, crown: { flat: 0.06, gentleLow: 0.003, gentleHigh: 0.1, domed: 0.015 },
  heightPoints: { seat: 6, side: 7, gap: 7 }, topMm: { share: 0.015, flush: 10, other: 3 },
  plan: { rectangle: 0.9, roundedHigh: 0.995, roundedLow: 0.8, round: 0.9, roundAspect: 1.2, oval: 0.95 },
} as const;

/** A reading: what the comparison needs, a few words for the agent, and the parts it was read on. */
export interface Reading { value: Readonly<Record<string, unknown>>; text: string; parts: string[] }
export interface BuildReadings {
  readings: Partial<Record<ReviewQuestionId, Reading>>;
  /** The build has a seat but no such part (a photo that shows one contradicts it once). */
  noBack: boolean;
  noSides: boolean;
}
type Put = (q: ReviewQuestionId, value: Record<string, unknown>, text: string, parts?: readonly string[]) => void;
type Box = { min: [number, number, number]; max: [number, number, number] };
type Zone = { z0: number; z1: number; x0: number; x1: number; y0: number; y1: number };

// ------------------------------------------------------------------------------------------------------------ helpers

const tokensOf = (name: string): string[] => name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z]+/).filter((token) => token.length > 0);
const hasWord = (name: string, words: readonly string[]): boolean => tokensOf(name).some((token) => words.includes(token) || (token.endsWith('s') && words.includes(token.slice(0, -1))));
const NOT_LEG = ['rail', 'board', 'rest', 'stool', 'beam', 'frame', 'end'];
const isLeg = (name: string): boolean => hasWord(name, ['leg', 'foot', 'feet', 'caster', 'castor', 'glide']) && !hasWord(name, NOT_LEG);
const NOT_SEAT = ['back', 'backrest', 'head', 'headrest', 'headboard', 'arm', 'armrest', 'side', 'slat', 'rail', 'skirt', 'frame', 'panel', 'piping', 'leg', 'trim', 'apron', 'base', 'deck', 'throw', 'pillow', 'lumbar', 'bolster'];
const HANDLE = ['handle', 'knob', 'pull', 'dial', 'grip'];
const LEAF = ['door', 'drawer'];
const FEATURES: Readonly<Record<string, readonly string[]>> = {
  display: ['display', 'screen', 'lcd', 'control'], vent: ['vent', 'grille', 'grill', 'louvre', 'louver'], grip: ['grip', 'slot', 'recess', 'handle', 'pull'], niche: ['niche', 'recess', 'compartment', 'shelf', 'cavity'],
};
const size = (mesh: PartMesh, k: 0 | 1 | 2): number => mesh.max[k] - mesh.min[k];
const planArea = (mesh: PartMesh): number => size(mesh, 0) * size(mesh, 1);
function boxOf(meshes: readonly PartMesh[]): Box {
  const min: Box['min'] = [Infinity, Infinity, Infinity], max: Box['max'] = [-Infinity, -Infinity, -Infinity];
  for (const mesh of meshes) for (const k of [0, 1, 2] as const) { min[k] = Math.min(min[k], mesh.min[k]); max[k] = Math.max(max[k], mesh.max[k]); }
  return { min, max };
}
function quantile(values: readonly number[], q: number): number {
  const sorted = values.filter((value) => !Number.isNaN(value)).sort((a, b) => a - b);
  return sorted.length === 0 ? NaN : sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
}
const median = (values: readonly number[]): number => quantile(values, 0.5);
const round = (value: number, digits = 0): number => Math.round(value * 10 ** digits) / 10 ** digits + 0;
const deg = (slope: number): number => (Math.atan(slope) * 180) / Math.PI;
/** A line's slope by least squares; null under four points. */
function slopeOf(points: readonly (readonly [number, number])[]): number | null {
  if (points.length < 4) return null;
  const mx = points.reduce((sum, p) => sum + p[0], 0) / points.length, my = points.reduce((sum, p) => sum + p[1], 0) / points.length;
  const den = points.reduce((sum, p) => sum + (p[0] - mx) ** 2, 0);
  return den > 0 ? points.reduce((sum, p) => sum + (p[0] - mx) * (p[1] - my), 0) / den : null;
}

/** Boxes that touch or overlap (within `gap` mm), as groups of indices. */
function touching(boxes: readonly { min: readonly number[]; max: readonly number[] }[], gap: number): number[][] {
  const root = boxes.map((_box, i) => i);
  const find = (i: number): number => { let at = i; while (root[at] !== at) at = root[at]!; return at; };
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    if ([0, 1, 2].every((k) => boxes[i]!.min[k]! <= boxes[j]!.max[k]! + gap && boxes[j]!.min[k]! <= boxes[i]!.max[k]! + gap)) root[find(i)] = find(j);
  }
  const groups = new Map<number, number[]>();
  boxes.forEach((_box, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), i]));
  return [...groups.values()];
}

/**
 * The slit census of a line: how many grooves cross it. A groove is at least `minMm` deeper than the surface on both sides
 * (the nearest within `window` mm) and at most `BANDS.grooveWidthMm` wide; an open gap between two solids is one at any width.
 */
export function grooves(line: MapLine, minMm: number = BANDS.grooveMm, window = 45): number {
  const { pos, depth } = line;
  const first = depth.findIndex((d) => !Number.isNaN(d)), last = depth.findLastIndex((d) => !Number.isNaN(d));
  if (first < 0 || last - first < 4) return 0;
  const step = pos[1]! - pos[0]!;
  const reach = Math.max(2, Math.round(window / step));
  const nearest = (from: number, to: number): number => {
    let best = Infinity;
    for (let i = Math.max(first, from); i <= Math.min(last, to); i++) if (depth[i]! < best) best = depth[i]!;
    return best;
  };
  let count = 0, length = 0, opened = false;
  const close = (): void => {
    if (length > 0 && (opened || length * step <= BANDS.grooveWidthMm)) count += 1;
    length = 0; opened = false;
  };
  for (let i = first; i <= last; i++) {
    const d = depth[i]!;
    const open = Number.isNaN(d);
    const level = open ? 0 : Math.max(nearest(i - reach, i - 1), nearest(i + 1, i + reach));
    // A groove whose floor is open is one groove, not two or three.
    if (open || (level !== Infinity && d - level >= minMm)) { opened ||= open; length += 1; } else close();
  }
  close();
  return count;
}

/** The largest lasting jump of a line's surface, mm: the medians of 25 mm before and after a 30 mm step, less the line's own slope. */
export function ledge(line: MapLine): number {
  const { pos, depth } = line;
  if (pos.length < 8) return 0;
  const step = pos[1]! - pos[0]!;
  // The line's own slope is the median of its local ones, so the jump itself does not count in it.
  const apart = Math.max(1, Math.round(10 / step));
  const local = median(depth.slice(apart).map((d, i) => (d - depth[i]!) / (apart * step)));
  const slope = Number.isNaN(local) ? 0 : local;
  const half = Math.max(1, Math.round(15 / step)), span = Math.max(2, Math.round(25 / step));
  // Both sides must be flat over their 25 mm (a rounded edge or a curve is not a ledge).
  const flat = (part: readonly number[]): boolean => !part.some(Number.isNaN) && Math.max(...part) - Math.min(...part) <= Math.max(8, 25 * Math.abs(slope) + 4);
  let best = 0;
  for (let i = half + span; i < pos.length - half - span; i++) {
    const before = depth.slice(i - half - span, i - half), after = depth.slice(i + half, i + half + span);
    if (flat(before) && flat(after)) best = Math.max(best, Math.abs(median(after) - median(before) - slope * (2 * half + span) * step));
  }
  return best;
}

/** The inside intervals of `meshes` along x at (y, z), merged where they meet within 0.5 mm. */
function solidsAlongX(meshes: readonly PartMesh[], y: number, z: number): [number, number][] {
  const all: [number, number][] = [];
  for (const mesh of meshes) {
    if (y < mesh.min[1] || y > mesh.max[1] || z < mesh.min[2] || z > mesh.max[2]) continue;
    const hits = hitsAlong(mesh, 0, 1, 2, y, z);
    if (hits.length % 2 === 0) for (let i = 0; i < hits.length; i += 2) all.push([hits[i]!, hits[i + 1]!]);
  }
  const out: [number, number][] = [];
  for (const [from, to] of all.sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && from <= last[1] + 0.5) last[1] = Math.max(last[1], to); else out.push([from, to]);
  }
  return out;
}

/** The centre of a part's horizontal cut at `z` (its box there); null when it cuts nothing. */
function cutCentre(mesh: PartMesh, z: number): [number, number] | null {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  const t = mesh.tri;
  for (let i = 0; i < t.length; i += 9) for (const [p, q] of [[0, 3], [3, 6], [6, 0]] as const) {
    const za = t[i + p + 2]!, zb = t[i + q + 2]!;
    if ((za - z) * (zb - z) > 0 || za === zb) continue;
    const s = (z - za) / (zb - za), x = t[i + p]! + s * (t[i + q]! - t[i + p]!), y = t[i + p + 1]! + s * (t[i + q + 1]! - t[i + p + 1]!);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return Number.isFinite(x0) ? [(x0 + x1) / 2, (y0 + y1) / 2] : null;
}

/** The pieces of a set: groups of touching parts that each stand on the floor and hold a tenth of the whole; the largest first. */
function piecesOf(meshes: readonly PartMesh[]): PartMesh[][] {
  const floor = boxOf(meshes).min[2];
  const groups = touching(meshes, 3).map((group) => group.map((i) => meshes[i]!));
  const volume = (group: readonly PartMesh[]): number => { const b = boxOf(group); return (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]); };
  const total = groups.reduce((sum, group) => sum + volume(group), 0);
  if (groups.length < 2 || !groups.every((group) => boxOf(group).min[2] <= floor + 5 && volume(group) >= 0.1 * total)) return [[...meshes]];
  return groups.sort((a, b) => volume(b) - volume(a));
}

// ----------------------------------------------------------------------------------------------------------- readings

/** What the reading functions share about one build (its largest piece). */
interface Scene {
  map: BuildMaps; meshes: readonly PartMesh[]; box: Box; W: number; D: number; H: number; floor: number;
  pct: (z: number) => number;
  /** The names of parts by how often their pixels occur in `ids`. */
  names: (ids: readonly number[]) => string[];
  /** A line without the handles in front of it (a handle's pixels take the depth before them). */
  clean: (line: MapLine) => MapLine;
  isHandle: (id: number) => boolean;
}

/** Every attribute of a build that can be read; null when the maps cannot be made (a bound, or nothing to read). */
export function buildReadings(all: readonly PartMesh[], budgetMs = MAP_BUDGET_MS): BuildReadings | null {
  // One budget for every map of the build (code review: the largest part's own map had a second one).
  const deadline = Date.now() + budgetMs;
  const maps = (some: readonly PartMesh[]): BuildMaps | null => buildMaps(some, deadline - Date.now());
  if (all.length === 0) return null;
  const pieces = piecesOf(all);
  const meshes = pieces[0]!;
  const map = maps(meshes);
  if (!map) return null;
  const out: BuildReadings = { readings: {}, noBack: false, noSides: false };
  const put: Put = (q, value, text, parts = []) => { out.readings[q] = { value, text, parts: [...new Set(parts)].slice(0, 6) }; };
  const box = boxOf(meshes);
  const H = box.max[2] - box.min[2], floor = box.min[2];
  if (!(H > 0)) return null;
  const isHandle = (id: number): boolean => id >= 0 && hasWord(meshes[id]!.name, HANDLE);
  const scene: Scene = {
    map, meshes, box, W: box.max[0] - box.min[0], D: box.max[1] - box.min[1], H, floor, isHandle,
    pct: (z) => (100 * (z - floor)) / H,
    names: (ids) => {
      const seen = new Map<number, number>();
      for (const id of ids) if (id >= 0) seen.set(id, (seen.get(id) ?? 0) + 1);
      return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => meshes[id]!.name);
    },
    clean: (line) => {
      let before = NaN;
      const depth = line.depth.map((d, i) => (isHandle(line.id[i]!) ? before : (before = d)));
      return { pos: line.pos, depth, id: line.id };
    },
  };
  // The seat, by name: a cushion or a mattress, else a part called a seat.
  const soft = meshes.filter((mesh) => hasWord(mesh.name, ['cushion', 'mattress', 'pad']) && !hasWord(mesh.name, NOT_SEAT));
  const seats = soft.length > 0 ? soft : meshes.filter((mesh) => hasWord(mesh.name, ['seat']) && !hasWord(mesh.name, NOT_SEAT));
  const { zone, under } = readZone(scene, seats, put);
  readNamed(scene, pieces, zone, put);
  readLegs(scene, pieces, put);
  if (zone && zone.z1 - zone.z0 > 0.02 * H) readBody(scene, zone, put);
  readPlan(scene, maps, put);
  if (seats.length > 0) readSeat(scene, seats, zone, under, put, out);
  return out;
}

/** The body's zone and its underside: with a seat, what is under it; else the tall wide parts, or the top of a product that only has legs. */
function readZone(scene: Scene, seats: readonly PartMesh[], put: Put): { zone: Zone | null; under: number | null } {
  const { map, meshes, box, W, D, H, floor, pct } = scene;
  const footprint = W * D;
  let zone: Zone | null = null;
  let under: number | null = null;
  const zoneOf = (b: Box): Zone => ({ z0: b.min[2], z1: b.max[2], x0: b.min[0], x1: b.max[0], y0: b.min[1], y1: b.max[1] });
  if (seats.length > 0) {
    const seat = boxOf(seats);
    // The lowest tenth of the whole underside, legs left out (a bed's frame stands round its mattress, thin floor runners do not count).
    const lows: number[] = [];
    for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) {
      const hit = mapAt(map.bottom, box.min[0] + ((i + 0.5) / 40) * W, box.min[1] + ((j + 0.5) / 40) * D);
      if (hit.id >= 0 && !isLeg(meshes[hit.id]!.name)) lows.push(hit.at);
    }
    under = lows.length > 20 ? quantile(lows, 0.1) : null;
    if (under !== null) {
      // A plinth on the floor is not the body.
      const z0 = Math.max(under, ...meshes.filter((mesh) => hasWord(mesh.name, ['plinth']) && mesh.min[2] <= floor + 5).map((mesh) => mesh.max[2]));
      zone = { ...zoneOf(seat), z0, z1: seat.min[2] > z0 + 0.05 * H ? seat.min[2] : seat.max[2] };
    }
  } else {
    const board = meshes.filter((mesh) => mesh.max[2] >= box.max[2] - 2 && planArea(mesh) >= 0.5 * footprint && size(mesh, 2) <= 0.25 * H).sort((a, b) => b.max[2] - a.max[2])[0];
    const bulk = meshes.filter((mesh, i) => mesh !== board && !isLeg(mesh.name) && !scene.isHandle(i) && !hasWord(mesh.name, ['plinth']) && size(mesh, 2) >= 0.25 * H && planArea(mesh) >= 0.05 * footprint);
    if (bulk.length > 0) {
      zone = zoneOf(boxOf(bulk));
      under = zone.z0;
      // A plinth under it (a part on the floor, half as wide or more): the body stands on the floor.
      const widest = Math.max(...bulk.map(planArea));
      if (meshes.some((mesh) => mesh.min[2] <= floor + 5 && !isLeg(mesh.name) && planArea(mesh) >= 0.5 * widest && mesh.max[2] >= zone!.z0 - 3)) under = floor;
      if (board) {
        const row = mapLine(map.front, 'u', board.min[2] - Math.max(10, 0.03 * H), box.min[0], box.max[0]);
        const seen = row.pos.filter((_p, i) => row.id[i]! >= 0 && !scene.isHandle(row.id[i]!));
        if (seen.length >= 0.4 * row.pos.length) {
          const past = Math.min(seen[0]! - board.min[0], board.max[0] - seen.at(-1)!);
          put('top_overhang', { mm: past, W }, `the build's ${board.name} stands ${round(Math.abs(past))} mm ${past >= 0 ? 'out past' : 'in from'} the body on each side`, [board.name]);
        }
      }
    } else if (board && meshes.some((mesh) => isLeg(mesh.name) && mesh.max[2] >= board.min[2] - 0.05 * H)) {
      zone = zoneOf(board);
      under = board.min[2];
    }
  }
  if (under !== null) put('under_gap', { pct: pct(under) }, `the underside of the build's body is ${round(under - floor)} mm above the floor (${round(pct(under))} % of the height)`);
  return { zone, under };
}

/** Doors and drawers, handles, and the features of a face: by the words of part names. */
function readNamed(scene: Scene, pieces: readonly PartMesh[][], zone: Zone | null, put: Put): void {
  const { map, meshes, box, D } = scene;
  const every = pieces.flat();
  const leaves = every.filter((mesh) => hasWord(mesh.name, LEAF) && !hasWord(mesh.name, HANDLE))
    .sort((a, b) => size(b, 0) * size(b, 2) - size(a, 0) * size(a, 2));
  if (leaves.length > 0) {
    // A leaf inside a larger one (its frame, glass, relief) is part of it.
    const kept: PartMesh[] = [];
    const overlap = (a: PartMesh, b: PartMesh): number => [0, 2].reduce((area, k) => area * Math.max(0, Math.min(a.max[k]!, b.max[k]!) - Math.max(a.min[k]!, b.min[k]!)), 1);
    for (const leaf of leaves) if (!kept.some((big) => overlap(big, leaf) >= 0.8 * Math.max(1, size(leaf, 0) * size(leaf, 2)))) kept.push(leaf);
    put('front_leaves', { count: kept.length }, `the build has ${kept.length}`, kept.map((leaf) => leaf.name));
  }
  const shown = new Map<number, number>();
  for (const side of Object.values(map)) for (const id of side.id) if (id >= 0) shown.set(id, (shown.get(id) ?? 0) + 1);
  const visible = meshes.filter((_mesh, i) => (shown.get(i) ?? 0) >= 4);
  const handles = every.filter((mesh) => hasWord(mesh.name, HANDLE) && (visible.includes(mesh) || !meshes.includes(mesh)));
  if (handles.length > 0) {
    const groups = touching(handles, 0.5);
    put('handle_count', { count: groups.length }, `the build has ${groups.length} that can be seen`, groups.map((group) => handles[group[0]!]!.name));
  }
  const features = Object.keys(FEATURES).filter((feature) => visible.some((mesh) => hasWord(mesh.name, FEATURES[feature]!)));
  const buried = meshes.filter((mesh) => !visible.includes(mesh) && Object.values(FEATURES).some((words) => hasWord(mesh.name, words))).map((mesh) => mesh.name);
  // An open recess shows as depth, whatever it is named.
  if (zone && !features.includes('niche')) {
    let deep = 0, seen = 0;
    for (let i = 1; i < 40; i++) for (let j = 1; j < 40; j++) {
      const hit = mapAt(map.front, zone.x0 + (i / 40) * (zone.x1 - zone.x0), zone.z0 + (j / 40) * (box.max[2] - zone.z0));
      if (hit.id < 0) continue;
      seen += 1;
      if (hit.at > box.min[1] + 0.2 * D) deep += 1;
    }
    if (seen > 0 && deep >= 0.03 * seen) features.push('niche');
  }
  put('face_features', { features }, `the build shows ${features.length > 0 ? features.join(', ') : 'none of them'}${buried.length > 0 ? `; hidden inside other parts: ${buried.slice(0, 4).join(', ')}` : ''}`, buried);
}

/** What stands on the floor, and how the legs lean. */
function readLegs(scene: Scene, pieces: readonly PartMesh[][], put: Put): void {
  const { map: { bottom }, meshes, box, W, D, H, floor } = scene;
  const contact = new Uint8Array(bottom.w * bottom.h);
  let cover = 0;
  for (let i = 0; i < bottom.at.length; i++) if (bottom.id[i]! >= 0) { cover += 1; if (bottom.at[i]! <= floor + 6) contact[i] = 1; }
  let contacts = 0, large = false;
  for (let start = 0; start < contact.length; start++) {
    if (contact[start] !== 1) continue;
    const stack = [start];
    contact[start] = 2;
    let px = 0, i0 = Infinity, i1 = 0, j0 = Infinity, j1 = 0;
    while (stack.length > 0) {
      const at = stack.pop()!, i = at % bottom.w, j = (at - i) / bottom.w;
      px += 1; i0 = Math.min(i0, i); i1 = Math.max(i1, i); j0 = Math.min(j0, j); j1 = Math.max(j1, j);
      for (const [ni, nj] of [[i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]] as const) {
        const next = nj * bottom.w + ni;
        if (ni >= 0 && nj >= 0 && ni < bottom.w && nj < bottom.h && contact[next] === 1) { contact[next] = 2; stack.push(next); }
      }
    }
    contacts += 1;
    if (px > 0.05 * cover || (Math.max(i1 - i0, j1 - j0) + 1) * bottom.px > 0.25 * Math.max(W, D)) large = true;
  }
  const legs = pieces.flat().filter((mesh) => isLeg(mesh.name) && mesh.min[2] <= floor + 10);
  const named = touching(legs, 0.5).length;
  // A runner, a plinth or a pedestal is not a leg: not counted, so not compared.
  if (pieces.length === 1 && !large && contacts > 0) put('leg_count', { counts: named > 0 ? [contacts, named] : [contacts] }, `the build stands on ${contacts} separate feet`, legs.map((mesh) => mesh.name));
  const cx = (box.min[0] + box.max[0]) / 2, cy = (box.min[1] + box.max[1]) / 2;
  const leans = legs.filter((mesh) => meshes.includes(mesh) && size(mesh, 2) >= 0.05 * H && size(mesh, 2) >= 1.5 * Math.min(size(mesh, 0), size(mesh, 1))).flatMap((mesh) => {
    const foot = cutCentre(mesh, mesh.min[2] + 0.1 * size(mesh, 2)), head = cutCentre(mesh, mesh.min[2] + 0.9 * size(mesh, 2));
    return foot && head ? [deg((Math.hypot(foot[0] - cx, foot[1] - cy) - Math.hypot(head[0] - cx, head[1] - cy)) / (0.8 * size(mesh, 2)))] : [];
  });
  if (leans.length > 0) {
    const lean = median(leans);
    put('leg_lean', { deg: lean }, `the build's legs ${Math.abs(lean) < 1 ? 'are vertical' : `lean ${round(Math.abs(lean))} degrees ${lean > 0 ? 'outward' : 'inward'} at the floor`}`, legs.map((mesh) => mesh.name));
  }
}

/** The body's front and side: one piece or several, its surface, its front edge from above, its width from bottom to top. */
function readBody(scene: Scene, zone: Zone, put: Put): void {
  const { map, meshes, W, names, clean } = scene;
  const height = zone.z1 - zone.z0;
  /** A line without the ends that lie far behind the face (a seat that stands out in front of the sides). */
  const faceOnly = (line: MapLine): MapLine => {
    const near = quantile(line.depth, 0.1) + 0.08 * W;
    const from = line.depth.findIndex((d) => d <= near), to = line.depth.findLastIndex((d) => d <= near) + 1;
    return { pos: line.pos.slice(Math.max(0, from), to), depth: line.depth.slice(Math.max(0, from), to), id: line.id.slice(Math.max(0, from), to) };
  };
  const isLeaf = (id: number): boolean => id >= 0 && hasWord(meshes[id]!.name, LEAF);
  const inner = <T>(list: readonly T[]): T[] => list.slice(Math.floor(0.08 * list.length), Math.ceil(0.92 * list.length));
  for (const [face, view, from, to] of [['front', map.front, zone.x0, zone.x1], ['side', map.left, zone.y0, zone.y1]] as const) {
    const inset = 0.02 * (to - from);
    const lines = [0.35, 0.5, 0.65].map((share) => faceOnly(clean(mapLine(view, 'u', zone.z0 + share * height, from + inset, to - inset))));
    const columns = [0.2, 0.5, 0.8].map((share) => faceOnly(clean(mapLine(view, 'v', from + share * (to - from), zone.z0 + 0.06 * height, zone.z1 - 0.06 * height))));
    const ids = lines.flatMap((line) => line.id);
    const ribs = Math.min(...lines.map((line) => grooves(line, BANDS.ribMm, 30))), ribsUp = Math.min(...columns.map((line) => grooves(line, BANDS.ribMm, 30)));
    // One piece or several: not behind doors and drawers, and not on a ribbed face (its ribs are not blocks).
    if (ids.filter(isLeaf).length < 0.2 * ids.filter((id) => id >= 0).length && ribs < BANDS.ribsMany) {
      const counts = lines.map((line) => grooves(line));
      const middle = median(counts);
      put(face === 'front' ? 'front_pieces' : 'side_pieces', { grooved: counts.filter((n) => n > 0).length }, middle > 0 ? `the build's is ${middle + 1} pieces with grooves or gaps between them` : 'the build\'s is one piece', names(ids));
    }
    const read = [...lines.map((line) => ({ pos: inner(line.pos), depth: inner(line.depth), id: inner(line.id) })), ...columns];
    const jump = Math.max(...read.map(ledge));
    // Relief: the spread of a line's depth about its own straight fit.
    const relief = Math.max(...read.map((line) => {
      const points = line.pos.map((p, i) => [p, line.depth[i]!] as const).filter(([, d]) => !Number.isNaN(d));
      const slope = slopeOf(points) ?? 0;
      const rest = points.map(([p, d]) => d - slope * p);
      return rest.length > 4 ? quantile(rest, 0.95) - quantile(rest, 0.05) : 0;
    }));
    const many = Math.max(ribs, ribsUp);
    put(face === 'front' ? 'front_surface' : 'side_surface', { ribs: many, jump, relief },
      many >= BANDS.ribsMany ? `the build's has ${many} parallel grooves` : relief < BANDS.reliefMm ? 'the build\'s is flat' : `the build's largest step is ${round(jump)} mm, with ${many} grooves`, names(ids));
  }
  // The front edge from above: the nearest surface over the zone's middle, column by column.
  const edge = Array.from({ length: 29 }, (_v, i) => quantile(clean(mapLine(map.front, 'v', zone.x0 + (0.15 + (0.7 * i) / 28) * (zone.x1 - zone.x0), zone.z0 + 0.2 * height, zone.z0 + 0.8 * height)).depth, 0.1));
  if (!edge.some(Number.isNaN)) {
    const bow = (median(edge.slice(0, 4)) + median(edge.slice(-4))) / 2 - median(edge.slice(12, 17));
    put('front_plan', { bow: bow / W }, `the build's front edge ${Math.abs(bow) < 0.01 * W ? 'is straight' : `${bow > 0 ? 'bows out' : 'curves in'} by ${round(Math.abs(bow))} mm`}`);
  }
  const widths = [0.2, 0.5, 0.8].map((share) => {
    const row = mapLine(map.front, 'u', zone.z0 + share * height, -Infinity, Infinity);
    const seen = row.pos.filter((_p, i) => row.id[i]! >= 0);
    return seen.length > 0 ? seen.at(-1)! - seen[0]! : NaN;
  });
  if (!widths.some(Number.isNaN)) put('body_profile', { low: widths[0]! / W, mid: widths[1]! / W, high: widths[2]! / W }, `the build is ${widths.map((width) => round(width)).join(', ')} mm wide at the bottom, middle and top of its body`);
}

/** The outline of the largest horizontal part, on its own. */
function readPlan(scene: Scene, maps: (meshes: readonly PartMesh[]) => BuildMaps | null, put: Put): void {
  const { meshes, W, D } = scene;
  const flat = meshes.filter((mesh) => size(mesh, 2) <= 0.5 * Math.max(size(mesh, 0), size(mesh, 1))).sort((a, b) => planArea(b) - planArea(a))[0];
  if (!flat || planArea(flat) < 0.4 * W * D) return;
  const own = maps([flat])?.top;
  if (!own) return;
  const share = (own.id.reduce((sum, id) => sum + (id >= 0 ? 1 : 0), 0) * own.px ** 2) / planArea(flat);
  const long = Math.max(size(flat, 0), size(flat, 1)), short = Math.min(size(flat, 0), size(flat, 1));
  put('plan_shape', { share, aspect: long / Math.max(1, short) }, `the build's ${flat.name} fills ${round(100 * share)} % of its ${round(size(flat, 0))} x ${round(size(flat, 1))} mm rectangle`, [flat.name]);
}

/** The seat, the back behind it and the sides beside it. */
function readSeat(scene: Scene, seats: readonly PartMesh[], zone: Zone | null, under: number | null, put: Put, out: BuildReadings): void {
  const { map, meshes, box, H, floor, pct } = scene;
  const seat = boxOf(seats);
  const half = (seat.max[0] - seat.min[0]) / 2, cx = (seat.max[0] + seat.min[0]) / 2, deepY = seat.max[1] - seat.min[1];
  const seatIds = new Set(seats.map((mesh) => meshes.indexOf(mesh)));
  const seatNames = seats.map((mesh) => mesh.name);
  const tops: number[] = [];
  for (let i = 3; i <= 7; i++) for (let j = 3; j <= 7; j++) {
    const hit = mapAt(map.top, seat.min[0] + (i / 10) * 2 * half, seat.min[1] + (j / 10) * deepY);
    if (seatIds.has(hit.id)) tops.push(hit.at);
  }
  const seatTop = tops.length >= 5 ? quantile(tops, 0.9) : seat.max[2];
  put('seat_height', { pct: pct(seatTop) }, `the build's seat top is at ${round(pct(seatTop))} % of the height (${round(seatTop - floor)} mm)`, seatNames);
  const big = [...seats].sort((a, b) => planArea(b) - planArea(a))[0]!;
  const topAt = (u: number, v: number): number => { const hit = mapAt(map.top, big.min[0] + u * size(big, 0), big.min[1] + v * size(big, 1)); return seatIds.has(hit.id) ? hit.at : NaN; };
  const middle = median([topAt(0.5, 0.5), topAt(0.45, 0.5), topAt(0.55, 0.5), topAt(0.5, 0.42)]), edge = median([topAt(0.12, 0.5), topAt(0.88, 0.5), topAt(0.5, 0.12), topAt(0.5, 0.88)]);
  if (!Number.isNaN(middle) && !Number.isNaN(edge)) put('seat_crown', { rise: (middle - edge) / Math.min(size(big, 0), size(big, 1)) }, `the middle of the build's ${big.name} rises ${round(middle - edge)} mm over its edges`, [big.name]);
  const across = [0.4, 0.6].map((share) => grooves(mapLine(map.top, 'u', seat.min[1] + share * deepY, seat.min[0] + 0.02 * half, seat.max[0] - 0.02 * half)) + 1);
  let columns = 0, reach = -Infinity;
  for (const mesh of [...seats].sort((a, b) => a.min[0] - b.min[0])) { if (mesh.min[0] >= reach - 0.1 * size(mesh, 0)) columns += 1; reach = Math.max(reach, mesh.max[0]); }
  put('seat_columns', { counts: [...new Set([...across, columns])] }, `the build's seat has ${columns}`, seatNames);
  readBack(scene, { cx, half, midY: (seat.min[1] + seat.max[1]) / 2, seatTop }, put, out);

  // The sides: what stands beyond the seat's edges, at its mid depth.
  const { W } = scene;
  const others = meshes.filter((mesh) => !seats.includes(mesh));
  const depths = [0.35, 0.5, 0.65].map((share) => seat.min[1] + share * deepY);
  const both = ([-1, 1] as const).flatMap((sign) => {
    const inside = sign < 0 ? seat.min[0] : seat.max[0], outside = sign < 0 ? box.min[0] : box.max[0];
    if (Math.abs(outside - inside) < 0.012 * W) return [];
    const heights: number[] = [], ids: number[] = [];
    for (const y of depths) {
      const line = mapLine(map.top, 'u', y, Math.min(inside, outside), Math.max(inside, outside));
      const found = line.depth.map((d) => -d).filter((z) => !Number.isNaN(z));
      if (found.length > 0) { heights.push(Math.max(...found)); ids.push(...line.id); }
    }
    const top = median(heights);
    return heights.length >= 2 && top >= floor + 0.12 * H && top >= seat.min[2] - 0.1 * H ? [{ sign, top, ids }] : [];
  });
  if (both.length === 0) { out.noSides = true; return; }
  const sideNames = scene.names(both.flatMap((side) => side.ids));
  const sidePct = median(both.map((side) => pct(side.top)));
  put('side_height', { pct: sidePct }, `the tops of the build's sides are at ${round(sidePct)} % of the height`, sideNames);
  // Mirror sameness: the left map against the right one.
  let differ = 0, union = 0;
  for (let i = 0; i < map.left.at.length; i++) {
    const a = map.left.id[i]! >= 0, b = map.right.id[i]! >= 0;
    if (!a && !b) continue;
    union += 1;
    if (a !== b || Math.abs(map.left.at[i]! + map.right.at[i]! - (box.min[0] + box.max[0])) > BANDS.sidesDiffer.mm) differ += 1;
  }
  const share = differ / Math.max(1, union);
  put('sides_same', { share }, `the build's left and right sides ${share > BANDS.sidesDiffer.same ? 'differ' : 'are mirror images'}`, sideNames);
  // Thickness: the outermost solid beside the seat, at half the height above the seat and at half of the whole side.
  const base = under ?? floor;
  const thickness = (at: (top: number) => number): number[] => {
    const found = both.flatMap((side) => depths.flatMap((y) => {
      const solids = solidsAlongX(others, y, at(side.top));
      const outer = side.sign < 0 ? solids[0] : solids.at(-1);
      return outer && outer[1] - outer[0] <= W / 3 && (side.sign < 0 ? outer[0] < seat.min[0] : outer[1] > seat.max[0]) ? [outer[1] - outer[0]] : [];
    }));
    return found.length >= 2 ? [(100 * median(found)) / W] : [];
  };
  const pcts = [...thickness((top) => (top > seatTop + 0.04 * H ? (seatTop + top) / 2 : base + 0.75 * (top - base))), ...thickness((top) => (base + top) / 2)];
  if (pcts.length > 0) put('side_thickness', { pcts }, `one of the build's sides is ${round(pcts[0]!)} % of the width (${round((pcts[0]! * W) / 100)} mm)`, sideNames);
  readOuterFaces(scene, both, depths, zone?.z0 ?? base, sideNames, put);
  // The seat against the sides: the open distance at the seat's mid height, and the fronts.
  const zMid = (seat.min[2] + seat.max[2]) / 2;
  const gaps = [0.25, 0.5, 0.75].flatMap((part) => {
    const y = seat.min[1] + part * deepY;
    // The least gap over three heights: a rounded edge at one height is not an open slot.
    const found = both.flatMap((side) => {
      const least = [0.25, 0.4, 0.5].flatMap((up) => {
        const z = seat.min[2] + up * (seat.max[2] - seat.min[2]);
        const mine = solidsAlongX(seats, y, z), rest = solidsAlongX(others, y, z);
        if (mine.length === 0) return [];
        const from = side.sign < 0 ? mine[0]![0] : mine.at(-1)![1];
        const facing = side.sign < 0 ? rest.findLast(([a]) => a < from) : rest.find(([, b]) => b > from);
        return facing ? [Math.max(0, side.sign < 0 ? from - facing[1] : facing[0] - from)] : [];
      });
      return least.length > 0 ? [Math.min(...least)] : [];
    });
    return found.length > 0 ? [Math.max(...found)] : [];
  });
  if (gaps.length === 3) put('seat_to_sides', { gaps, mattress: seats.some((mesh) => hasWord(mesh.name, ['mattress'])) }, `the build leaves ${round(median(gaps), 1)} mm between the seat and the sides`, [...seatNames, ...sideNames]);
  const seatFront = median([-0.85, 0.85].map((x) => { const line = mapLine(map.front, 'v', cx + x * half, seat.min[2], seat.max[2]); return quantile(line.depth.filter((_d, i) => seatIds.has(line.id[i]!)), 0.1); }));
  const sideFront = median(both.map((side) => quantile(mapLine(map.front, 'v', side.sign < 0 ? (box.min[0] + seat.min[0]) / 2 : (box.max[0] + seat.max[0]) / 2, Math.min(zMid, side.top - 0.02 * H), side.top).depth, 0.1)));
  if (!Number.isNaN(seatFront) && !Number.isNaN(sideFront)) {
    const ahead = sideFront - seatFront;
    put('seat_front', { ahead }, `the build's seat front is ${Math.abs(ahead) < 1 ? 'level with' : `${round(Math.abs(ahead))} mm ${ahead > 0 ? 'in front of' : 'behind'}`} the front of its sides`, [...seatNames, ...sideNames]);
  }
}

/** The back: what the front view shows above the seat, behind its middle. */
function readBack(scene: Scene, seat: { cx: number; half: number; midY: number; seatTop: number }, put: Put, out: BuildReadings): void {
  const { map: { front, back }, box, H, names } = scene;
  const { cx, half, midY, seatTop } = seat;
  const behind = (line: MapLine): MapLine => ({ ...line, depth: line.depth.map((d) => (d > midY ? d : NaN)) });
  const rows: { z: number; line: MapLine }[] = [];
  for (let z = seatTop + 0.04 * H; z <= box.max[2]; z += front.px) {
    const line = behind(mapLine(front, 'u', z, cx - half, cx + half));
    if (line.depth.filter((d) => !Number.isNaN(d)).length >= 0.3 * line.depth.length) rows.push({ z, line });
  }
  const height = rows.length > 1 ? rows.at(-1)!.z - rows[0]!.z : 0;
  if (height < 0.08 * H) { out.noBack = true; return; }
  const z0 = rows[0]!.z;
  const parts = names(rows.flatMap(({ line }) => line.id.filter((_id, i) => !Number.isNaN(line.depth[i]!))));
  const up = [-0.45, 0.13, 0.4].map((x) => behind(mapLine(front, 'v', cx + x * half, z0, z0 + 0.97 * height)));
  const step = median(up.map(ledge));
  const faceRow = rows.map(({ line }) => quantile(line.depth.filter((_d, i) => Math.abs(line.pos[i]! - cx) <= 0.5 * half), 0.25));
  // Grooves between tiers bridged: a row far behind both its neighbours 35 mm away takes the nearer of them.
  const reach = Math.max(1, Math.round(35 / front.px));
  const face = rows.map(({ z }, i) => {
    const below = faceRow[i - reach] ?? NaN, over = faceRow[i + reach] ?? NaN, y = faceRow[i]!;
    return { share: (z - z0) / height, z, y: y > below + BANDS.grooveMm && y > over + BANDS.grooveMm ? Math.max(below, over) : y };
  }).filter(({ y }) => !Number.isNaN(y));
  const rear = rows.map(({ z }) => ({ share: (z - z0) / height, z, y: -quantile(mapLine(back, 'u', z, cx - 0.5 * half, cx + 0.5 * half).depth, 0.25) })).filter(({ y }) => !Number.isNaN(y));
  const fit = (points: typeof face): number | null => slopeOf(points.filter(({ share }) => share >= 0.15 && share <= 0.8).map(({ z, y }) => [z, y] as const));
  const own = fit(face), behindIt = fit(rear);
  // On a stepped back the front face's slope is the step: only its rear plane says how it leans.
  const stepped = step >= BANDS.ledgeMm.plain;
  const slopes = stepped ? (behindIt === null ? [] : [behindIt]) : own === null ? [] : [own, (own + (behindIt ?? own)) / 2];
  if (slopes.length > 0) {
    const lean = round(deg(slopes[0]!));
    put('back_lean', { degs: slopes.map(deg) }, `the build's back ${Math.abs(lean) < 1 ? 'is upright' : `leans ${Math.abs(lean)} degrees ${lean > 0 ? 'backward' : 'forward'}`} over ${round(height)} mm`, parts);
  }
  const inner = face.filter(({ share }) => share >= 0.1 && share <= 0.85);
  if (inner.length > 6 && !stepped) {
    const a = inner[0]!, b = inner.at(-1)!;
    const off = Math.max(...inner.map(({ z, y }) => Math.abs(y - (a.y + ((z - a.z) / (b.z - a.z)) * (b.y - a.y)))));
    put('back_profile', { off: off / (b.z - a.z) }, `the front of the build's back is at most ${round(off)} mm off a straight line`, parts);
  }
  const rowAt = (share: number): MapLine => rows.reduce((best, row) => (Math.abs((row.z - z0) / height - share) < Math.abs((best.z - z0) / height - share) ? row : best), rows[0]!).line;
  // Across at mid height, its grooves bridged: the nearest surface of a narrow window.
  const plan = rowAt(0.5);
  const near = (x: number): number => quantile(plan.depth.filter((_d, i) => Math.abs(plan.pos[i]! - x) <= 0.06 * half), 0);
  const bow = near(cx) - (near(cx - 0.85 * half) + near(cx + 0.85 * half)) / 2;
  if (!Number.isNaN(bow)) put('back_plan', { bow: bow / (1.7 * half) }, `the build's back is ${Math.abs(bow) < 0.017 * half ? 'flat' : `${round(Math.abs(bow))} mm ${bow > 0 ? 'deeper' : 'further forward'} in its middle`} across`, parts);
  const across = [0.3, 0.5, 0.7].map((share) => grooves(rowAt(share)) + 1);
  put('back_columns', { counts: [...new Set(across)] }, `the build's back has ${median(across)}`, parts);
  const tiers = up.map((line) => grooves(line) + 1);
  put('back_tiers', { counts: [...new Set(tiers)] }, `the build's back has ${median(tiers)}`, parts);
  put('back_surface', { step }, step >= BANDS.ledgeMm.stepped ? `the build's back steps ${round(step)} mm` : 'the build\'s back is one surface', parts);
}

/** The outer faces of the sides from their tops down to the body's bottom: a step, open space below, and the lean above it. */
function readOuterFaces(scene: Scene, both: readonly { sign: -1 | 1; top: number }[], depths: readonly number[], base: number, sideNames: readonly string[], put: Put): void {
  const { map, W, H } = scene;
  const faces = both.flatMap((side) => depths.map((y) => {
    const view = side.sign < 0 ? map.left : map.right;
    const { pos, depth } = mapLine(view, 'v', y, base, side.top);
    const outer = quantile(depth, 0.05), last = depth.length - 1, above = Math.max(2, Math.round(20 / view.px));
    let step = 0, open = 0, end = 0;
    for (let i = last; i >= 0; i--) {
      const d = depth[i]!;
      // Nothing, or something a fifth of the width further in: open space.
      if (Number.isNaN(d) || d - outer > 0.2 * W) { open += 1; if (end === 0) end = i; continue; }
      // The rounded top edge is not a step: nor the bottom one: from 12 % to 88 % of the height, against the level 20 mm above.
      if (last - i <= 0.12 * last || i <= 0.12 * last || end > 0) continue;
      const jump = Math.abs(d - depth[Math.min(last, i + above)]!);
      if (jump > Math.max(BANDS.sideStep.stepped, step)) { step = jump; end = jump > BANDS.sideStep.unbroken ? i : 0; }
    }
    const from = Math.max(end + 2, 0.2 * last);
    const points = pos.map((p, i) => [p, -depth[i]!] as const).filter(([, d], i) => !Number.isNaN(d) && i >= from && i <= 0.88 * last);
    return { step, open: open / Math.max(1, depth.length), slope: points.length * view.px >= 0.05 * H ? slopeOf(points) : null };
  }));
  const step = median(faces.map((face) => face.step)), open = median(faces.map((face) => face.open));
  put('side_reach', { step, open }, open >= 0.25 ? 'the build\'s sides are open underneath' : step > BANDS.sideStep.stepped ? `the outer face of the build's sides steps ${round(step)} mm on the way down` : 'the outer face of the build\'s sides runs down unbroken', sideNames);
  const slopes = faces.flatMap((face) => (face.slope === null ? [] : [face.slope]));
  if (slopes.length < 2) return;
  const lean = deg(median(slopes));
  put('side_lean', { deg: lean }, `the build's sides ${Math.abs(lean) < 1 ? 'are vertical' : `lean ${round(Math.abs(lean))} degrees ${lean > 0 ? 'outward' : 'inward'}`}`, sideNames);
}

// --------------------------------------------------------------------------------------------------------- comparison

export type Verdict = 'agree' | 'contradict' | 'unread' | 'cannot_tell' | 'none';
export interface Comparison { q: ReviewQuestionId; answer: string; photos: number[]; verdict: Verdict; reading?: string; parts: string[]; topic: string }

/** One fact asked in two ways is one topic (its contradictions count once). */
const TOPIC: Partial<Record<ReviewQuestionId, string>> = {
  back_surface: 'back shape', back_profile: 'back shape', front_pieces: 'body front', front_surface: 'body front', side_pieces: 'body side', side_surface: 'body side', side_reach: 'side height', side_height: 'side height',
};
const BACK_QUESTIONS: readonly ReviewQuestionId[] = ['back_lean', 'back_plan', 'back_profile', 'back_columns', 'back_tiers', 'back_surface'];
const SIDE_QUESTIONS: readonly ReviewQuestionId[] = ['side_lean', 'sides_same', 'side_thickness', 'side_reach', 'seat_to_sides', 'seat_front', 'side_height'];
const numbersOf = (value: unknown): number[] => (Array.isArray(value) ? value.filter((n): n is number => typeof n === 'number') : []);

/** Whether an answer (not `none`, not `cannot_tell`) contradicts a reading. */
function contradicts(q: ReviewQuestionId, a: ReviewAnswer['a'], value: Readonly<Record<string, unknown>>): boolean {
  const n = (key: string): number => value[key] as number;
  const word = String(a), said = Number(a);
  switch (q) {
    case 'back_lean': { const [lo, hi] = BANDS.backLean[word]!, degs = numbersOf(value.degs); return degs.every((d) => d < lo) || degs.every((d) => d > hi); }
    case 'side_lean': return word === 'upright' ? Math.abs(n('deg')) > BANDS.sideUprightDeg : word === 'outward' ? n('deg') < BANDS.sideLeanDeg : n('deg') > -BANDS.sideLeanDeg;
    case 'leg_lean': return word === 'vertical' ? Math.abs(n('deg')) > BANDS.legVerticalDeg : word === 'outward' ? n('deg') < BANDS.legLeanDeg : n('deg') > -BANDS.legLeanDeg;
    case 'front_plan': return word === 'straight' ? Math.abs(n('bow')) > BANDS.frontBow.straight : word === 'bowed_out' ? n('bow') < BANDS.frontBow.bowed : n('bow') > -BANDS.frontBow.bowed;
    case 'back_plan': return word === 'straight' ? Math.abs(n('bow')) > BANDS.backBow.straight : word === 'gentle' ? Math.abs(n('bow')) < BANDS.backBow.gentle : n('bow') < BANDS.backBow.wraps;
    case 'back_profile': return word === 'straight' ? n('off') > BANDS.backCurve.straight : n('off') < BANDS.backCurve.curved;
    case 'body_profile': {
      const low = n('low'), mid = n('mid'), high = n('high'), { constant, named } = BANDS.bodyWidth;
      if (word === 'constant') return Math.max(low, mid, high) - Math.min(low, mid, high) > constant;
      if (word === 'wider_up') return high - low < named;
      if (word === 'narrower_up') return low - high < named;
      return word === 'waist' ? Math.min(low, high) - mid < named : mid - Math.max(low, high) < named;
    }
    case 'front_pieces': case 'side_pieces': return word === 'one' ? n('grooved') >= 2 : word === 'separate' && n('grooved') === 0;
    case 'back_columns': case 'back_tiers': case 'seat_columns': case 'leg_count': return !numbersOf(value.counts).includes(said);
    case 'front_leaves': case 'handle_count': return n('count') !== said;
    case 'sides_same': return word === 'same' ? n('share') > BANDS.sidesDiffer.same : n('share') < BANDS.sidesDiffer.different;
    case 'side_thickness': return numbersOf(value.pcts).every((p) => Math.abs(p - said) > BANDS.sideThickness.points && Math.abs(p - said) > BANDS.sideThickness.share * Math.max(p, said));
    case 'side_reach': {
      const open = n('open') >= 0.25;
      return word === 'unbroken' ? open || n('step') > BANDS.sideStep.unbroken : word === 'open' ? n('open') < 0.05 : !open && n('step') <= BANDS.sideStep.stepped;
    }
    case 'seat_to_sides': {
      const gaps = numbersOf(value.gaps), most = value.mattress === true ? BANDS.seatGapMm.mattress : BANDS.seatGapMm.other;
      return word === 'touching' ? gaps.filter((gap) => gap > most).length >= 2 : gaps.every((gap) => gap < BANDS.seatGapMm.gap);
    }
    case 'seat_front': return word === 'flush' ? Math.abs(n('ahead')) > BANDS.seatFrontMm.flush : word === 'forward' ? n('ahead') < BANDS.seatFrontMm.other : n('ahead') > -BANDS.seatFrontMm.other;
    case 'front_surface': case 'side_surface':
      return word === 'plain' ? n('ribs') >= BANDS.ribsMany || n('jump') >= BANDS.ledgeMm.plain : word === 'ribbed' ? n('ribs') < BANDS.ribsFew
        : word === 'framed' ? n('relief') < BANDS.reliefMm : n('jump') < BANDS.ledgeMm.stepped && n('relief') < BANDS.ledgeMm.stepped;
    case 'back_surface': return word === 'continuous' ? n('step') >= BANDS.ledgeMm.plain : n('step') < BANDS.ledgeMm.backStepped;
    case 'seat_crown': return word === 'flat' ? n('rise') > BANDS.crown.flat : word === 'gentle' ? n('rise') < BANDS.crown.gentleLow || n('rise') > BANDS.crown.gentleHigh : n('rise') < BANDS.crown.domed;
    case 'face_features': return (Array.isArray(a) ? a : [word]).some((feature) => !(value.features as string[]).includes(feature));
    case 'seat_height': return Math.abs(n('pct') - said) > BANDS.heightPoints.seat;
    case 'side_height': return Math.abs(n('pct') - said) > BANDS.heightPoints.side;
    case 'under_gap': return Math.abs(n('pct') - said) > BANDS.heightPoints.gap;
    case 'top_overhang': return word === 'flush' ? Math.abs(n('mm')) > Math.max(BANDS.topMm.flush, BANDS.topMm.share * n('W')) : word === 'overhangs' ? n('mm') < BANDS.topMm.other : n('mm') > -BANDS.topMm.other;
    case 'plan_shape': {
      const share = n('share'), { rectangle, roundedHigh, roundedLow, round: circle, roundAspect, oval } = BANDS.plan;
      return word === 'rectangle' ? share < rectangle : word === 'rounded' ? share > roundedHigh || share < roundedLow : word === 'round' ? share > circle || n('aspect') > roundAspect : word === 'oval' && share > oval;
    }
  }
}

/** Every answer against the build's readings (see `contradicts`), in the answers' order. */
export function compareAnswers(answers: readonly ReviewAnswer[], build: BuildReadings): Comparison[] {
  const said = new Set<string>();
  return answers.map((answer) => {
    const base = { q: answer.q, answer: Array.isArray(answer.a) ? answer.a.join(', ') : String(answer.a), photos: answer.p, parts: [] as string[], topic: TOPIC[answer.q] ?? answer.q };
    const reading = build.readings[answer.q];
    if (answer.a === CANNOT_TELL) return { ...base, verdict: 'cannot_tell' as const };
    // "None" contradicts only a count of parts the build has.
    if (answer.a === NONE) return reading && (answer.q === 'front_leaves' || answer.q === 'handle_count') ? { ...base, verdict: 'contradict' as const, reading: reading.text, parts: reading.parts } : { ...base, verdict: 'none' as const };
    // A back or sides the photos show and the build lacks: said once.
    const lacks = build.noBack && BACK_QUESTIONS.includes(answer.q) ? 'back' : build.noSides && SIDE_QUESTIONS.includes(answer.q) ? 'sides' : null;
    if (lacks) {
      if (said.has(lacks)) return { ...base, verdict: 'unread' as const };
      said.add(lacks);
      return { ...base, verdict: 'contradict' as const, reading: lacks === 'back' ? 'the build has no back above its seat' : 'the build has nothing beside its seat', topic: lacks };
    }
    if (!reading) return { ...base, verdict: 'unread' as const };
    return { ...base, verdict: contradicts(answer.q, answer.a, reading.value) ? 'contradict' as const : 'agree' as const, reading: reading.text, parts: reading.parts };
  });
}

/** How many separate facts the photos contradict (`Comparison.topic`). */
export const contradictedTopics = (comparisons: readonly Comparison[]): number => new Set(comparisons.filter((each) => each.verdict === 'contradict').map((each) => each.topic)).size;
