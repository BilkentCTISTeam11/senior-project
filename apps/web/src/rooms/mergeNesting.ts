import { classifyNesting } from '@keyif/scene-engine';
import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import type { HomeDetail } from './homes.api';

/**
 * P3-4d S3: the home views' "Tek oda yap" (docs/tasks/mobile/P3-4d-nested-rooms-to-zones.md §8). Pure helpers: which room of a nested
 * pair is merged into which, and the text lines of the confirmation from the API's dry-run summary.
 */

/** `MergeSummaryResponse` of `POST /homes/:id/spaces/:spaceId/merge` (the fields the dialog reads). */
export interface MergeSummary {
  intoSpaceId: string;
  removedSpaceId: string;
  zone: { id: string; name: string; area: number } | null;
  zoneSkipped?: 'TOO_SMALL' | 'TOO_NARROW' | 'NOT_ONE_PIECE' | 'ZONE_LIMIT' | 'INVALID';
  clippedArea: number;
  /** S4: CLIP (the small room lies inside) or UNION (partial overlap); absent on an older server = CLIP. */
  mode?: 'CLIP' | 'UNION';
  newArea?: number;
  edgesChanged?: number;
  openingsReattached?: number;
  openingsDropped?: number;
  coloursLost?: number;
  /** m, the removed room's floor minus A's. */
  floorDelta: number;
  ceilingChange?: { from: number; to: number };
  ceilingWarning: boolean;
  moved: { objects: number; structures: number; structureOpenings: number; openings: number };
  dropped: { openings: number; structures: number; structureOpenings: number };
  duplicates: number;
  connections: { removed: number; repointed: number; stale: number };
}

export interface MergeResponse {
  home?: unknown;
  merge?: MergeSummary;
  replay?: true;
}

/** `intoId` is the larger room (A, keeps its floor); `removedId` the smaller one (B, becomes a zone). */
export interface MergePlan {
  intoId: string;
  removedId: string;
  /** NESTED: the small room becomes a zone (CLIP). PARTIAL: the rooms overlap partly, the floor becomes their union (UNION). */
  kind: 'NESTED' | 'PARTIAL';
}

/** The placed room's floor in the home frame, as `nestedPairs` draws it; null when it cannot be placed. */
function homeRing(home: Pick<HomeDetail, 'levels' | 'spaces'>, spaceId: string): Vec2[] | null {
  const s = home.spaces.find((x) => x.id === spaceId);
  const level = s && home.levels.find((l) => l.id === s.levelId);
  if (!s || !level || !s.placed || s.room.invalid || s.room.floorPolygon.length < 3) return null;
  return s.room.floorPolygon.map((p) => {
    const h = spaceToHome(s, level.elevation, [p[0], p[1]]);
    return [h.x, h.z] as Vec2;
  });
}

/**
 * The merge a pair of `nestedPairs` allows: a NESTED or PARTIAL pair (`classifyNesting`; DUPLICATE keeps today's actions). The
 * pair's ids are sorted, not by size, so the smaller room (`smaller`) is the one that is removed. The API classifies again.
 */
export function mergePlan(home: Pick<HomeDetail, 'levels' | 'spaces'>, pair: { aId: string; bId: string }): MergePlan | null {
  const a = homeRing(home, pair.aId);
  const b = homeRing(home, pair.bId);
  if (!a || !b) return null;
  const c = classifyNesting(a, b);
  if (c.kind !== 'NESTED' && c.kind !== 'PARTIAL') return null;
  return c.smaller === 'b' ? { intoId: pair.aId, removedId: pair.bId, kind: c.kind } : { intoId: pair.bId, removedId: pair.aId, kind: c.kind };
}

/** A STAIR joined to the removed room (its rise changes by the floor delta), and whether that room is its lower end (A side). */
export function stairsOfRemoved(home: Pick<HomeDetail, 'connections'>, plan: MergePlan): { touches: boolean; lower: boolean } {
  let touches = false;
  let lower = false;
  for (const c of home.connections) {
    if (c.kind !== 'STAIR') continue;
    const joinsInto = c.spaceAId === plan.intoId || c.spaceBId === plan.intoId;
    if (c.spaceAId === plan.removedId && !joinsInto) { touches = true; lower = true; }
    else if (c.spaceBId === plan.removedId && !joinsInto) touches = true;
  }
  return { touches, lower };
}

type T = (key: string, options?: Record<string, unknown>) => string;

export interface MergeNames {
  /** The larger room's name. */
  a: string;
  /** The removed room's name. */
  b: string;
}

/** Number text in the UI language (`4,25`). */
export const formatMergeNumber = (language: string, value: number, digits: number): string =>
  new Intl.NumberFormat(language, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);

/** The confirmation's lines, only those that apply (spec §8); the last one is always "cannot be undone". */
export function mergeLines(t: T, s: MergeSummary, names: MergeNames, stair: { touches: boolean }, language: string): string[] {
  const { a, b } = names;
  const k = (key: string) => `homes.merge.lines.${key}`;
  const out: string[] = [];
  if (s.mode === 'UNION') out.push(t(k('union'), { area: formatMergeNumber(language, s.newArea ?? 0, 2) }));
  else if (s.zone) out.push(t(k('zone'), { a, b, zone: s.zone.name, area: formatMergeNumber(language, s.zone.area, 2) }));
  else out.push(t(k('noZone'), { a, b, reason: t(`homes.merge.zoneSkipped.${s.zoneSkipped ?? 'INVALID'}`) }));
  if (s.ceilingWarning && s.ceilingChange) {
    out.push(t(k('ceiling'), { a, b, from: formatMergeNumber(language, s.ceilingChange.from, 2), to: formatMergeNumber(language, s.ceilingChange.to, 2) }));
  }
  const cm = Math.round(Math.abs(s.floorDelta) * 100);
  if (cm >= 1 && stair.touches) out.push(t(k('floorDelta'), { cm }));
  if ((s.edgesChanged ?? 0) > 0 && s.mode === 'UNION') out.push(t(k('unionEdges'), { count: s.edgesChanged }));
  if ((s.openingsReattached ?? 0) > 0 && s.mode === 'UNION') out.push(t(k('unionReattached'), { count: s.openingsReattached }));
  if ((s.openingsDropped ?? 0) > 0 && s.mode === 'UNION') out.push(t(k('unionDropped'), { count: s.openingsDropped }));
  if ((s.coloursLost ?? 0) > 0 && s.mode === 'UNION') out.push(t(k('unionColours'), { count: s.coloursLost }));
  if (s.moved.objects > 0) out.push(t(k('movedObjects'), { count: s.moved.objects, a }));
  if (s.moved.structures > 0) out.push(t(k('movedStructures'), { count: s.moved.structures, a }));
  if (s.moved.openings > 0) out.push(t(k('movedOpenings'), { count: s.moved.openings, a }));
  if (s.dropped.openings > 0) out.push(t(k('droppedOpenings'), { count: s.dropped.openings }));
  if (s.dropped.structures > 0) out.push(t(k('droppedStructures'), { count: s.dropped.structures, a }));
  if (s.duplicates > 0) out.push(t(k('duplicates'), { count: s.duplicates }));
  if (s.connections.removed > 0) out.push(t(k('connectionsRemoved'), { count: s.connections.removed }));
  if (s.connections.repointed > 0) out.push(t(k('connectionsRepointed'), { count: s.connections.repointed, a }));
  out.push(t(k('irreversible')));
  return out;
}

/** The refusal codes of the merge route that have their own text; anything else is `OTHER`. */
export const MERGE_REFUSALS = [
  'ROOM_HAS_DESIGN', 'MERGE_FLOOR_MISMATCH', 'MERGE_HAS_AREAS', 'MERGE_NOT_NESTED', 'MERGE_TOO_LARGE', 'MERGE_KIND_MISMATCH',
  'MERGE_NOT_ONE_PIECE', 'MERGE_INVALID', 'STAIR_ROOM_NOT_ELIGIBLE', 'OPENING_ABOVE_CEILING',
] as const;
export type MergeRefusalCode = (typeof MERGE_REFUSALS)[number] | 'OTHER';

export const mergeRefusalCode = (code: string): MergeRefusalCode => ((MERGE_REFUSALS as readonly string[]).includes(code) ? (code as MergeRefusalCode) : 'OTHER');

/** The refusal sentence; `ROOM_HAS_DESIGN` names the room the server names (`details.name`), else `fallbackName`. */
export function mergeRefusalText(t: T, code: string, details: unknown, fallbackName: string): string {
  const refusal = mergeRefusalCode(code);
  if (refusal === 'ROOM_HAS_DESIGN') {
    const named = typeof details === 'object' && details !== null ? (details as { name?: unknown }).name : undefined;
    return t('homes.merge.refusal.ROOM_HAS_DESIGN', { name: typeof named === 'string' && named.trim() ? named : fallbackName });
  }
  if (refusal === 'MERGE_TOO_LARGE') {
    // One code, two causes: the union's corner cap (the server sends the vertex counts) or the object / structure caps.
    const d = typeof details === 'object' && details !== null ? (details as { vertices?: unknown; maxVertices?: unknown }) : {};
    if (typeof d.maxVertices === 'number' || typeof d.vertices === 'number') return t('homes.merge.refusal.MERGE_TOO_LARGE_CORNERS');
  }
  return t(`homes.merge.refusal.${refusal}`);
}

/** After a successful merge: the sentence for the page; "Sığdır" is suggested when a stair started in the merged room. */
export function mergeDoneText(t: T, summary: MergeSummary | undefined, replay: boolean, names: MergeNames, stairLower: boolean): string {
  // A replay carries no summary; it exists only when the zone marker was found, so the zone is named after the removed room.
  const zone = summary ? summary.zone : replay ? { name: names.b } : null;
  const done = zone ? t('homes.merge.done', { a: names.a, b: zone.name }) : t('homes.merge.doneNoZone', { a: names.a });
  return stairLower ? `${done} ${t('homes.merge.fitHint')}` : done;
}
