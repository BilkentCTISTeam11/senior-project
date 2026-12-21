/**
 * OC-30 step 4 (`sc-5a`): the code-only checks V1 on a build, with no photo and no paid call: a part hidden inside another
 * (`agent-visibility.ts`), mirror twins that differ (`agent-twins.ts`) and what changed since the reviewed build. Lines only,
 * never a refusal and never part of `passed` (OC-30 §3.6, step 4). The joints' `sc-5a` rules live in `agent-joints.ts`.
 *
 * Hidden parts. A part no view shows gives a line when
 *  - it lies just under one part's face and inside that part (`under`: at least `V1_UNDER_SHARE` of its pixels within
 *    `V1_SKIN_MM` under the surface seen, all of the same part, and its box centre inside that part's solid): a face feature
 *    built a hair behind the face it belongs on (batch 1: M09's display and handle slot 0.5 mm inside the body's front); or
 *  - it lies inside one other part's solid at any depth (`inside`: at least `V1_INSIDE_SHARE` of its points; architect review:
 *    a feature buried 6–30 mm is the same defect deeper); or
 *  - it showed in an earlier build of the round (at least `V1_SEEN_MIN_PX` pixels in one view) and shows no more, unless what
 *    hides it now is a part no earlier build showed (doors added in front of shelves: the change was meant).
 * Any other hidden part (a hub inside a hollow shade, a drawer box behind its front) is only counted, for the admin log.
 *
 * Pure: no I/O.
 */
import type { PartMesh } from './agent-thickness';
import { hitsAlong } from './agent-thickness';
import type { PartSight, VisibilityReading } from './agent-visibility';
import type { TwinPair } from './agent-twins';

/** How deep under the surface seen a hidden part still lies "just under" it, mm. */
export const V1_SKIN_MM = 5;
/** The share of a hidden part's pixels (in its best view) that must lie within `V1_SKIN_MM` under one part. */
export const V1_UNDER_SHARE = 0.5;
/** A part counts as seen in a build when one view shows at least this many of its pixels (thin parts flicker below it). */
export const V1_SEEN_MIN_PX = 8;
/** A hidden part smaller than this in every view (pixels) is not read: the raster cannot tell. */
export const V1_COVER_MIN_PX = 8;
/** The share of a hidden part's points that must lie inside one other part's solid for `inside`. */
export const V1_INSIDE_SHARE = 0.9;
/** Since the review: a part's box side that moved more than this, mm, is a change (the log's; not a line). */
export const V1_DRIFT_MM = 5;
/** At most this many names a list of a line holds. */
export const V1_NAMES_MAX = 6;

/** A part of a build as the drift reads it: its box and whether it was seen. */
export interface SightPart {
  name: string; min: [number, number, number]; max: [number, number, number];
  /** One view shows at least `V1_SEEN_MIN_PX` of its pixels. */
  seen: boolean;
  /** No view shows a pixel of it (the hidden rule's own test). Absent in older stored sights: read as not hidden. */
  hidden?: boolean;
}
/** A hidden part that gives a line. */
export interface HiddenPart { part: string; why: 'under' | 'inside' | 'became'; over?: string; depthMm?: number; view?: string; lastSeen?: number }

/** Inside along one axis line through p: an odd crossing count reads nothing. */
function insideAlong(mesh: PartMesh, axis: 0 | 1 | 2, p: readonly [number, number, number]): boolean | null {
  const [u, v] = ([0, 1, 2] as const).filter((each) => each !== axis) as [0 | 1 | 2, 0 | 1 | 2];
  const hits = hitsAlong(mesh, axis, u, v, p[u], p[v]).sort((a, b) => a - b).filter((value, i, all) => i === 0 || value - all[i - 1]! > 1e-6);
  if (hits.length % 2 !== 0) return null;
  for (let i = 0; i < hits.length; i += 2) if (hits[i]! <= p[axis] && p[axis] <= hits[i + 1]!) return true;
  return false;
}
/** Whether point p lies inside a mesh's solid: the majority of the three axis lines that read (an open or doubled shell misreads one). */
export function insideSolid(mesh: PartMesh, p: readonly [number, number, number]): boolean {
  if ([0, 1, 2].some((k) => p[k]! < mesh.min[k]! || p[k]! > mesh.max[k]!)) return false;
  const votes = ([0, 1, 2] as const).map((axis) => insideAlong(mesh, axis, p)).filter((vote): vote is boolean => vote !== null);
  return votes.length > 0 && votes.filter((vote) => vote).length * 2 > votes.length;
}
/** Up to 48 points of a mesh's volume side: its triangles' centroids pulled 1 % towards its box centre. */
function pointsOf(mesh: PartMesh): [number, number, number][] {
  const t = mesh.tri;
  const n = t.length / 9;
  const step = Math.max(1, Math.floor(n / 48));
  const c = [0, 1, 2].map((k) => (mesh.min[k]! + mesh.max[k]!) / 2);
  const out: [number, number, number][] = [];
  for (let i = 0; i < n && out.length < 48; i += step) {
    const p = [0, 1, 2].map((k) => (t[i * 9 + k]! + t[i * 9 + 3 + k]! + t[i * 9 + 6 + k]!) / 3);
    out.push(p.map((value, k) => value + 0.01 * (c[k]! - value)) as [number, number, number]);
  }
  return out;
}

/**
 * The hidden parts of a reading that give a line, and how many others are hidden (the admin count). `seenBefore`: the parts
 * seen in an earlier build of the round, with the last build that showed each.
 */
export function hiddenParts(reading: VisibilityReading, meshes: readonly PartMesh[], seenBefore: ReadonlyMap<string, number>, deadline = Infinity): { lines: HiddenPart[]; others: string[] } {
  const byName = new Map(meshes.map((mesh) => [mesh.name, mesh]));
  const lines: HiddenPart[] = [];
  const others: string[] = [];
  for (const sight of reading.parts) {
    if (sight.visiblePx > 0 || sight.coverPx < V1_COVER_MIN_PX) continue;
    // Code review: the inside test is bounded by the reading's deadline (past it, the part is only counted).
    const under = underOf(sight, byName) ?? (Date.now() <= deadline ? insideOf(sight, meshes) : null);
    if (under) lines.push(under);
    else if (seenBefore.has(sight.part) && (sight.hiddenBy === undefined || sight.hiddenBy === null || seenBefore.has(sight.hiddenBy))) {
      lines.push({ part: sight.part, why: 'became', lastSeen: seenBefore.get(sight.part)! });
    } else others.push(sight.part);
  }
  return { lines, others };
}

function underOf(sight: PartSight, byName: ReadonlyMap<string, PartMesh>): HiddenPart | null {
  const under = sight.under;
  if (!under || under.over === null || under.share < V1_UNDER_SHARE) return null;
  const mesh = byName.get(sight.part), over = byName.get(under.over);
  if (!mesh || !over) return null;
  const centre: [number, number, number] = [(mesh.min[0] + mesh.max[0]) / 2, (mesh.min[1] + mesh.max[1]) / 2, (mesh.min[2] + mesh.max[2]) / 2];
  if (!insideSolid(over, centre)) return null;
  return { part: sight.part, why: 'under', over: under.over, depthMm: Math.max(0, under.medianMm), view: under.view };
}

/** A hidden part lying inside one other part's solid (`V1_INSIDE_SHARE` of its points), at any depth. */
function insideOf(sight: PartSight, meshes: readonly PartMesh[]): HiddenPart | null {
  const mesh = meshes.find((each) => each.name === sight.part);
  if (!mesh) return null;
  const points = pointsOf(mesh);
  if (points.length === 0) return null;
  for (const other of meshes) {
    if (other === mesh || [0, 1, 2].some((k) => mesh.min[k]! > other.max[k]! || mesh.max[k]! < other.min[k]!)) continue;
    if (points.filter((p) => insideSolid(other, p)).length >= V1_INSIDE_SHARE * points.length) return { part: sight.part, why: 'inside', over: other.name };
  }
  return null;
}

/** The parts a build shows (for `seen` and the drift): seen when one view shows `V1_SEEN_MIN_PX` of its pixels. */
export function sightParts(reading: VisibilityReading, meshes: readonly PartMesh[]): SightPart[] {
  const byName = new Map(reading.parts.map((sight) => [sight.part, sight]));
  return meshes.map((mesh) => ({
    name: mesh.name, min: mesh.min.map(round1) as [number, number, number], max: mesh.max.map(round1) as [number, number, number],
    seen: (byName.get(mesh.name)?.bestViewPx ?? 0) >= V1_SEEN_MIN_PX,
    // Code review: as the hidden rule, a part too small for the raster is not read as hidden.
    hidden: (byName.get(mesh.name)?.visiblePx ?? 1) === 0 && (byName.get(mesh.name)?.coverPx ?? 0) >= V1_COVER_MIN_PX,
  }))
    // Code review: only parts a stored sight can hold (a printable name of 1-64 characters, a finite box); the others are left out.
    .filter((part) => /^[\x20-\x7e]{1,64}$/.test(part.name) && [...part.min, ...part.max].every(Number.isFinite));
}
const round1 = (value: number): number => Math.round(value * 10) / 10 + 0;

export interface ReviewDrift {
  /** The reviewed build's number. */
  build: number;
  removed: string[];
  added: string[];
  /** Seen in the reviewed build, not now. */
  hidden: string[];
  /** Box sides moved more than `V1_DRIFT_MM` on a part the review did not name: the largest move, mm (0.1), and on which side. */
  moved: { part: string; mm: number; side: string; from: number; to: number }[];
}

const SIDES = ['x min', 'y min', 'z min', 'x max', 'y max', 'z max'] as const;

/**
 * What changed since the reviewed build (OC-30 §3.6 3): parts removed and added, parts it showed that are hidden now, and parts
 * whose box moved; removed and moved only for parts the review did not name (`named`: the review's parts; `same`: how a name is
 * matched loosely). Null when nothing changed.
 */
export function reviewDrift(reviewed: { build: number; parts: readonly SightPart[] }, now: readonly SightPart[], named: readonly string[], same: (a: string, b: string) => boolean): ReviewDrift | null {
  const before = new Map(reviewed.parts.map((part) => [part.name, part]));
  const after = new Map(now.map((part) => [part.name, part]));
  const asked = (name: string): boolean => named.some((each) => same(each, name));
  const removed = reviewed.parts.filter((part) => !after.has(part.name) && !asked(part.name)).map((part) => part.name);
  const added = now.filter((part) => !before.has(part.name)).map((part) => part.name);
  const hidden = now.filter((part) => part.hidden === true && before.get(part.name)?.seen === true).map((part) => part.name);
  const moved: ReviewDrift['moved'] = [];
  for (const part of now) {
    const old = before.get(part.name);
    if (!old || asked(part.name)) continue;
    const sides = [...old.min, ...old.max].map((value, k) => ({ k, from: value, to: [...part.min, ...part.max][k]! }));
    const worst = sides.reduce((w, side) => (Math.abs(side.to - side.from) > Math.abs(w.to - w.from) ? side : w), sides[0]!);
    if (Math.abs(worst.to - worst.from) > V1_DRIFT_MM) moved.push({ part: part.name, mm: round1(Math.abs(worst.to - worst.from)), side: SIDES[worst.k]!, from: worst.from, to: worst.to });
  }
  moved.sort((p, q) => q.mm - p.mm);
  if (removed.length + added.length + hidden.length + moved.length === 0) return null;
  return { build: reviewed.build, removed, added, hidden, moved };
}

/**
 * The parts a reviewer's answer names (its differences', its parts' not ok, its missing and invented entries'), at most 64;
 * null when the answer does not read (then nothing is known of what it asked, and no drift is said).
 */
export function reviewNamedParts(answer: string): string[] | null {
  const start = answer.indexOf('{'), end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let value: unknown;
  try { value = JSON.parse(answer.slice(start, end + 1)); } catch { return null; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const names: string[] = [];
  const take = (item: unknown): void => {
    const part = typeof item === 'string' ? item : typeof item === 'object' && item !== null ? (item as { part?: unknown }).part : undefined;
    if (typeof part === 'string' && /^[\x20-\x7e]{1,64}$/.test(part) && !names.includes(part)) names.push(part);
  };
  for (const key of ['differences', 'missing', 'invented'] as const) if (Array.isArray(record[key])) (record[key] as unknown[]).forEach(take);
  if (Array.isArray(record.parts)) (record.parts as unknown[]).filter((item) => typeof item === 'object' && item !== null && (item as { verdict?: unknown }).verdict !== 'ok').forEach(take);
  return names.slice(0, 64);
}

/** The twins that differ. */
export const twinsDiffering = (pairs: readonly TwinPair[]): TwinPair[] => pairs.filter((pair) => !pair.ok);

/** The wall-clock budget of all of V1 on a build, the raster included, ms: past it the inside test and the twins stop where they are. */
export const V1_BUDGET_MS = 1_500;
/** At most this many V1 lines a build's result holds (hidden parts first, then twins, then the drift). */
export const V1_LINES_MAX = 8;
/** At most this many characters one V1 line holds (the result text is cut at `RESULT_TEXT_MAX`: the lines before stay whole). */
export const V1_LINE_CHARS = 400;
/** At most this many parts a stored sight holds (`lastSight`, `reviewed`); a build with more is not compared for drift. */
export const V1_SIGHT_MAX = 96;
/** At most this many parts `seen` holds. */
export const V1_SEEN_MAX = 128;

/** What a build's log keeps of V1 (names and counts; admin-only). */
export interface V1Entry {
  /** The hidden parts that gave a line. */
  hidden: string[];
  /** How many other parts are hidden (a hub inside a shade): counted only. */
  others: number;
  /** The twins that differ, `a~b`. */
  twins: string[];
  drift?: { build: number; removed: number; hidden: number; moved: number };
  /** The build is not centred on x = 0, so its twins were not compared (the offset, mm). */
  offCentreMm?: number;
  /** The reading could not be made (past its bound, or the file did not read). */
  unread?: true;
}

export interface V1Input {
  meshes: readonly PartMesh[] | null;
  /** The parts drawn without depth (`glbTransparentParts`). */
  transparent: ReadonlySet<string>;
  /** Parts an earlier build of the round showed, and the last build that did. */
  seenBefore: ReadonlyMap<string, number>;
  /** The reviewed build's sight and the parts its review named; null before a review. */
  reviewed: { build: number; parts: readonly SightPart[]; named: readonly string[]; lined?: boolean } | null;
  /** A piece's part (`pieceGroups`): a piece hidden under another piece of its own part is not a line. */
  partOf?: ReadonlyMap<string, string>;
  same: (a: string, b: string) => boolean;
  /** The line texts (`SC5A_TEXT`). */
  text: {
    under: (part: string, over: string, depthMm: number, view: string) => string;
    inside: (part: string, over: string) => string;
    became: (part: string, lastSeen: number) => string;
    offCentre: (xMm: number) => string;
    twins: (a: string, b: string, worstMm: number, at: string, toleranceMm: number) => string;
    drift: (build: number, parts: { removed: string; hidden: string }) => string;
  };
}
export interface V1Result {
  lines: string[];
  entry: V1Entry;
  /** This build's sight (null when not read or over `V1_SIGHT_MAX` parts), and `seen` after it. */
  sight: SightPart[] | null;
  seen: Map<string, number>;
  /** The drift since the review was said on this build (once a reviewed build). */
  driftLined?: true;
  /** Lines past `V1_LINES_MAX`, left out. */
  dropped: number;
}

const listed = (names: readonly string[]): string => (names.length <= V1_NAMES_MAX ? names.join(', ') : `${names.slice(0, V1_NAMES_MAX).join(', ')} and ${names.length - V1_NAMES_MAX} more`);
const capped = (line: string): string => (line.length <= V1_LINE_CHARS ? line : `${line.slice(0, V1_LINE_CHARS - 1)}…`);

/** V1 on one build (`build`: its number): the lines, the log entry, its sight and the parts seen so far. Pure. */
export function v1Check(build: number, input: V1Input, read: (meshes: readonly PartMesh[], transparent: ReadonlySet<string>) => VisibilityReading | null,
  twins: (meshes: readonly PartMesh[], deadline: number) => TwinPair[] | { offCentreMm: number }, budgetMs = V1_BUDGET_MS): V1Result {
  const deadline = Date.now() + budgetMs;
  const seen = new Map(input.seenBefore);
  const reading = input.meshes ? read(input.meshes, input.transparent) : null;
  if (!input.meshes || !reading) return { lines: [], entry: { hidden: [], others: 0, twins: [], unread: true }, sight: null, seen, dropped: 0 };
  const meshes = input.meshes;
  const found = hiddenParts(reading, meshes, input.seenBefore, deadline);
  const partOf = input.partOf ?? new Map<string, string>();
  const ownPiece = (hidden: HiddenPart): boolean => hidden.why !== 'became' && hidden.over !== undefined && partOf.has(hidden.part) && partOf.get(hidden.part) === (partOf.get(hidden.over) ?? hidden.over);
  const hidden = found.lines.filter((each) => !ownPiece(each));
  const others = [...found.others, ...found.lines.filter(ownPiece).map((each) => each.part)];
  const twinRead = twins(meshes, deadline);
  const pairs = Array.isArray(twinRead) ? twinsDiffering(twinRead) : [];
  const sight = sightParts(reading, meshes);
  const drift = input.reviewed && input.reviewed.parts.length <= V1_SIGHT_MAX && sight.length <= V1_SIGHT_MAX ? reviewDrift(input.reviewed, sight, input.reviewed.named, input.same) : null;
  // The newest last (a part seen again moves to the end, so the bound drops the longest unseen).
  for (const part of sight) if (part.seen) { seen.delete(part.name); seen.set(part.name, build); }
  // Architect review: what moved is the log's only (a review's fix moves other parts with it); removed and hidden parts are
  // said once for a reviewed build, on the first build after it that has them.
  const driftLine = drift && !input.reviewed?.lined && drift.removed.length + drift.hidden.length > 0;
  const all = [
    ...hidden.map((each) => (each.why === 'under' ? input.text.under(each.part, each.over!, each.depthMm!, each.view!)
      : each.why === 'inside' ? input.text.inside(each.part, each.over!) : input.text.became(each.part, each.lastSeen!))),
    ...(Array.isArray(twinRead) ? [] : [input.text.offCentre(twinRead.offCentreMm)]),
    ...pairs.map((pair) => input.text.twins(pair.a, pair.b, pair.worstMm, pair.at.join(','), pair.toleranceMm)),
    ...(driftLine ? [input.text.drift(drift.build, { removed: listed(drift.removed), hidden: listed(drift.hidden) })] : []),
  ];
  // Code review: the drift line keeps its slot when the cap is reached (it is said once, so it must not be cut).
  const head = all.slice(0, driftLine ? all.length - 1 : all.length);
  const lines = [...head.slice(0, V1_LINES_MAX - (driftLine ? 1 : 0)), ...(driftLine ? [all.at(-1)!] : [])].map(capped);
  const entry: V1Entry = {
    hidden: hidden.map((each) => each.part), others: others.length, twins: pairs.map((pair) => `${pair.a}~${pair.b}`),
    ...(Array.isArray(twinRead) ? {} : { offCentreMm: twinRead.offCentreMm }),
    ...(drift ? { drift: { build: drift.build, removed: drift.removed.length, hidden: drift.hidden.length, moved: drift.moved.length } } : {}),
  };
  // Only the parts kept: `seen` is bounded (the newest kept when over).
  const kept = new Map([...seen.entries()].slice(-V1_SEEN_MAX));
  return { lines, entry, sight: sight.length <= V1_SIGHT_MAX ? sight : null, seen: kept, ...(driftLine ? { driftLined: true as const } : {}), dropped: all.length - lines.length };
}
