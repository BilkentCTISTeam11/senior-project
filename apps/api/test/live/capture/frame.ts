/**
 * OC-11 (rules 17, 18) — the frame layer of the hybrid route. A model that cannot place a thin steel frame by
 * coordinates is given named points instead: landmarks on the hoop of the current draft (computed here from its ring)
 * and on the frame as the owner's phone scan measured it (its feet and the legs traced through its slices). It answers
 * with bars between those points, each end a landmark or a landmark plus an offset in mm; this file turns the bars into
 * cylinders and puts them in the draft in place of its frame. Everything else in the draft stays.
 *
 * Pure: no files, no network. The spike's frame mode (`spike.live.ts`) feeds it and builds what it returns.
 */
import { planeAxes } from '@keyif/scene-engine/blueprint';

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

/** Named points on the hoop's centre line: its four main points and every `step` degrees between them. */
export function hoopLandmarks(ring: DraftRing, step = 30): Landmark[] {
  const named: Record<number, [string, string]> = {
    0: ['hoop.right', 'the hoop at its right side (largest x), 0°'],
    90: ['hoop.back-top', 'the top of the hoop, at the back, 90°'],
    180: ['hoop.left', 'the hoop at its left side (smallest x), 180°'],
    270: ['hoop.front-bottom', 'the lowest point of the hoop, at the front, 270°'],
  };
  const out: Landmark[] = [];
  for (let deg = 0; deg < 360; deg += step) {
    const p = ringPoint(ring, deg);
    const [name, what] = named[deg] ?? [`hoop@${deg}`, `the hoop at ${deg}° (0 right, 90 top at the back, 180 left, 270 bottom at the front)`];
    out.push({ name, what: `${what}, on the centre line of its tube`, x: round(p.x), y: round(p.y), z: round(p.z) });
  }
  out.push({ name: 'hoop.centre', what: 'the centre of the hoop\'s circle (in the air, inside the bowl)', ...roundMm(ring.centre) });
  return out;
}

const roundMm = (p: Mm3): Mm3 => ({ x: round(p.x), y: round(p.y), z: round(p.z) });

// ---------------------------------------------------------------------------------------------------------------
// The scan's landmarks

export interface ScanCluster { id: string; x: number; y: number; z: number; sizeX: number; sizeZ: number; count: number; extrapolated?: boolean }
export interface ScanMeasureJson {
  alignment: { yawDeg: number; symmetry: number; topZmm: number; method: string };
  scanSize: { x: number; y: number; z: number };
  declared: { x: number; y: number; z: number };
  feet: ScanCluster[];
  slices: { y: number; clusters: ScanCluster[] }[];
}

/** A leg (or strut) followed up through the slices from a foot: its points from the floor up. */
export interface Chain { name: string; points: Landmark[] }

export interface ScanLandmarks {
  feet: Landmark[];
  chains: Chain[];
  /** Thin clusters of the slices that belong to no chain. */
  loose: Landmark[];
  /** How many clusters were wider than `thin` (the melted bowl and the web of cords): not bars, left out. */
  dropped: number;
  notes: string[];
}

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
      points.push({ name: `${name}.${level.y}`, what: `the ${name} leg (from ${foot.name}) where it passes ${level.y} mm`, x: next.x, y: level.y, z: next.z });
      last = next;
    }
    return { name, points };
  });
  const loose: Landmark[] = levels.flatMap((level) =>
    level.clusters.filter((c) => !used.has(c.id)).map((c) => ({ name: c.id, what: `a thin piece the scan cuts at ${level.y} mm (${c.sizeX} × ${c.sizeZ} mm across)`, x: c.x, y: level.y, z: c.z })),
  );
  return { feet: footMarks, chains, loose, dropped, notes };
}

// ---------------------------------------------------------------------------------------------------------------
// Points written as a landmark plus an offset

const POINT = /^\s*([A-Za-z][A-Za-z0-9_.@-]*?)\s*(?:([+-])\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\))?\s*$/;

/** "F1", "hoop.back-top + (0, -20, 15)" or "L2.120 - (5, 0, 0)" → the point, or an error saying why not. */
export function resolvePoint(text: string, table: ReadonlyMap<string, Mm3>): Mm3 | { error: string } {
  const match = POINT.exec(text);
  if (!match) return { error: `"${text}" is not a landmark or "landmark + (dx, dy, dz)"` };
  const [, name, sign, dx, dy, dz] = match;
  const base = table.get(name!);
  if (!base) return { error: `"${name}" is not a landmark or a joint defined before it` };
  const k = sign === '-' ? -1 : 1;
  return sign ? { x: base.x + k * Number(dx), y: base.y + k * Number(dy), z: base.z + k * Number(dz) } : { ...base };
}

// ---------------------------------------------------------------------------------------------------------------
// The answer: joints and bars

export const FRAME_MIRRORS = ['none', 'x'] as const;
export interface FrameJoint { id: string; at: string }
export interface FrameBar { id: string; from: string; via: string[]; to: string; mirror: (typeof FRAME_MIRRORS)[number]; radius: number | null; photos: number[]; why: string }
export interface FrameAnswer { topology: string; joints: FrameJoint[]; bars: FrameBar[]; uncertain: string[] }

/** Reads an answer leniently; null when it has no list of bars. */
export function frameAnswerOf(json: unknown): FrameAnswer | null {
  if (!isObject(json) || !Array.isArray(json.bars)) return null;
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  return {
    topology: typeof json.topology === 'string' ? json.topology : '',
    joints: (Array.isArray(json.joints) ? json.joints : []).filter(isObject).map((j) => ({ id: String(j.id ?? ''), at: String(j.at ?? '') })),
    bars: json.bars.filter(isObject).map((b) => ({
      id: String(b.id ?? ''),
      from: String(b.from ?? ''),
      via: strings(b.via),
      to: String(b.to ?? ''),
      mirror: b.mirror === 'x' ? 'x' : 'none',
      radius: typeof b.radius === 'number' && Number.isFinite(b.radius) ? b.radius : null,
      photos: Array.isArray(b.photos) ? b.photos.filter((p): p is number => Number.isInteger(p)) : [],
      why: typeof b.why === 'string' ? b.why : '',
    })),
    uncertain: strings(json.uncertain),
  };
}

export interface FrameBuild {
  /** The cylinders, in the draft's form (whole mm, from the left face, the floor and the back face). */
  cylinders: Json[];
  /** Every point of every bar as resolved, for the report and the map. */
  polylines: { id: string; mirror: 'none' | 'x'; points: Mm3[] }[];
  notes: string[];
  /** Bars that could not be built, with why. */
  refused: { id: string; why: string }[];
}

/**
 * Bars → cylinders. Joints are resolved in order (each may use the landmarks and the joints before it); each bar is the
 * polyline from, via..., to, one cylinder per straight piece (ids `<bar>` for one piece, `<bar>_1`, `<bar>_2`... for
 * more). A point within `snap` mm of the centre plane is put on it; a point outside the box is pulled in. A piece that
 * reaches the floor is a leg, any other a frame bar. A mirrored bar that lies on the centre plane is built once.
 */
export function barsToCylinders(answer: Pick<FrameAnswer, 'joints' | 'bars'>, landmarks: readonly Landmark[], box: BoxMm, options: { material: string; radius: number; snap?: number }): FrameBuild {
  const snap = options.snap ?? 15;
  const mid = box.width / 2;
  const notes: string[] = [];
  const refused: { id: string; why: string }[] = [];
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
      refused.push({ id: joint.id, why: joint.id ? 'a joint may not reuse a landmark\'s or another joint\'s name' : 'a joint needs an id' });
      continue;
    }
    const p = resolvePoint(joint.at, table);
    if ('error' in p) refused.push({ id: joint.id, why: p.error });
    else table.set(joint.id, settle(p, `joint ${joint.id}`));
  }
  const cylinders: Json[] = [];
  const polylines: FrameBuild['polylines'] = [];
  const ids = new Set<string>();
  for (const bar of answer.bars) {
    if (!bar.id || ids.has(bar.id)) {
      refused.push({ id: bar.id, why: bar.id ? 'two bars share this id' : 'a bar needs an id' });
      continue;
    }
    ids.add(bar.id);
    const resolved = [bar.from, ...bar.via, bar.to].map((text) => resolvePoint(text, table));
    const error = resolved.find((p): p is { error: string } => 'error' in p);
    if (error) {
      refused.push({ id: bar.id, why: error.error });
      continue;
    }
    const points = (resolved as Mm3[]).map((p, i) => settle(p, `bar ${bar.id} point ${i}`));
    const distinct = points.filter((p, i) => i === 0 || Math.hypot(p.x - points[i - 1]!.x, p.y - points[i - 1]!.y, p.z - points[i - 1]!.z) >= 1);
    if (distinct.length < 2) {
      refused.push({ id: bar.id, why: 'its ends are the same point' });
      continue;
    }
    let mirror = bar.mirror;
    if (mirror === 'x' && distinct.every((p) => p.x === mid)) {
      notes.push(`bar ${bar.id}: mirrored, but it lies on the centre plane: built once`);
      mirror = 'none';
    }
    const radius = Math.max(3, Math.min(20, round(bar.radius ?? options.radius)));
    polylines.push({ id: bar.id, mirror, points: distinct });
    for (let i = 0; i + 1 < distinct.length; i++) {
      const [from, to] = [distinct[i]!, distinct[i + 1]!];
      cylinders.push({
        id: distinct.length === 2 ? bar.id : `${bar.id}_${i + 1}`,
        role: Math.min(from.y, to.y) <= 20 ? 'leg' : 'frame',
        section: 'round',
        from,
        to,
        radiusFrom: radius,
        radiusTo: radius,
        material: options.material,
        mirror,
        repeat: { count: 1, step: { x: 0, y: 0, z: 0 } },
      });
    }
  }
  return { cylinders, polylines, notes, refused };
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
 * The draft with its frame replaced: every box and cylinder of the frame (see `isFramePart`) is removed and `cylinders`
 * are added. Rings, panels, fronts, materials and every other part stay as they are.
 */
export function replaceFrame(draft: unknown, cylinders: readonly Json[]): { draft: Json; removed: string[] } {
  if (!isObject(draft)) throw new Error('the draft is not an object');
  const metals = metalMaterials(draft);
  const removed: string[] = [];
  const keep = (list: unknown): Json[] =>
    (Array.isArray(list) ? list : []).filter((part) => {
      if (!isFramePart(part, metals)) return true;
      removed.push(String((part as Json).id));
      return false;
    }) as Json[];
  return { draft: { ...draft, boxes: keep(draft.boxes), cylinders: [...keep(draft.cylinders), ...cylinders] }, removed };
}

// ---------------------------------------------------------------------------------------------------------------
// The map of the landmarks

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A drawing of the landmarks in three straight views of the declared box, each `cell` px: from the left side (front
 * on the right, as the side look), from behind (the left face on the right), and from above (front at the bottom).
 * The hoop is drawn grey, the scan's legs blue, its feet red, the bars (when given) black, and every point that
 * has a short name is labelled. SVG text, for sharp to rasterise.
 */
export function landmarkMapSvg(input: { box: BoxMm; hoop: DraftRing | null; landmarks: readonly Landmark[]; chains: readonly Chain[]; bars?: FrameBuild['polylines']; title: string }, cell = 560): string {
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
  const hoop = input.hoop ? Array.from({ length: 73 }, (_, i) => ringPoint(input.hoop!, i * 5)) : [];
  const mirrorOf = (p: Mm3): Mm3 => ({ ...p, x: box.width - p.x });
  const parts: string[] = [];
  views.forEach((view, v) => {
    const ox = v * cell;
    const line = (points: Mm3[], colour: string, width: number) =>
      `<polyline fill="none" stroke="${colour}" stroke-width="${width}" points="${points.map((p) => view.px(p).map((n, k) => (k === 0 ? n + ox : n).toFixed(1)).join(',')).join(' ')}"/>`;
    parts.push(`<rect x="${ox}" y="0" width="${cell}" height="${cell}" fill="#fff" stroke="#ccc"/>`);
    parts.push(`<text x="${ox + 10}" y="22" font-size="15" font-family="Helvetica, Arial" fill="#333">${escapeXml(view.name)}</text>`);
    parts.push(line([{ x: 0, y: 0, z: 0 }, { x: box.width, y: 0, z: 0 }, { x: box.width, y: 0, z: box.depth }, { x: 0, y: 0, z: box.depth }, { x: 0, y: 0, z: 0 }].map((p) => p), '#ddd', 1));
    if (hoop.length) parts.push(line(hoop, '#999', 3));
    for (const chain of input.chains) if (chain.points.length > 1) parts.push(line(chain.points, '#2a6fdb', 2));
    for (const bar of input.bars ?? []) {
      parts.push(line(bar.points, '#111', 4));
      if (bar.mirror === 'x') parts.push(line(bar.points.map(mirrorOf), '#111', 4));
    }
    for (const mark of input.landmarks) {
      const [x, y] = view.px(mark);
      const foot = /^F\d+$/.test(mark.name);
      const hoopMark = mark.name.startsWith('hoop');
      // Chain points other than every second level stay unlabelled: the drawing would be unreadable.
      const label = foot || hoopMark || /\.(40|120|200|280|360|440)$/.test(mark.name);
      parts.push(`<circle cx="${(x + ox).toFixed(1)}" cy="${y.toFixed(1)}" r="${foot ? 6 : 3.5}" fill="${foot ? '#d22' : hoopMark ? '#777' : '#2a6fdb'}"/>`);
      if (label) parts.push(`<text x="${(x + ox + 6).toFixed(1)}" y="${(y - 5).toFixed(1)}" font-size="11" font-family="Helvetica, Arial" fill="#222">${escapeXml(mark.name)}</text>`);
    }
  });
  const height = cell + 30;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${cell * 3}" height="${height}"><rect width="100%" height="100%" fill="#fff"/>${parts.join('')}<text x="10" y="${cell + 22}" font-size="14" font-family="Helvetica, Arial" fill="#333">${escapeXml(input.title)}</text></svg>`;
}
