import { compensateOriginShift } from '@keyif/scene-schema';
import { CONNECTION_PARAMS_MAX_BYTES, stairParamsIssue } from '../homes.rules';

/**
 * Pure rules of the multi-room capture endpoints (docs/tasks/mobile/P3-2-multi-room-capture.md §5.2-§5.4).
 * Kept free of Prisma so they can be unit-tested.
 */

/** Levels are matched by elevation, never by story index (§4.2): a level within this distance is the same level. */
export const LEVEL_MATCH_TOLERANCE = 0.5;

/** Body caps of `PUT /homes/:id/capture-layout` (§5.3); the home limits (HOME_LIMITS) are checked separately. */
export const CAPTURE_LAYOUT_CAPS = { levels: 20, spaces: 200, connections: 300 } as const;

/** Connection kinds a capture layout may create (§4.3). */
export const CAPTURE_CONNECTION_KINDS = ['DOOR', 'OPENING', 'STAIR'] as const;
export type CaptureConnectionKind = (typeof CAPTURE_CONNECTION_KINDS)[number];

export interface LevelLike {
  id: string;
  elevation: number;
  sortOrder: number;
}

/**
 * The existing level nearest to `elevation` within ±LEVEL_MATCH_TOLERANCE, or null. Ties go to the lower stacking
 * position, then the smaller id, so the choice is deterministic.
 */
export function matchLevel<T extends LevelLike>(levels: readonly T[], elevation: number): T | null {
  let best: T | null = null;
  let bestDistance = Infinity;
  for (const level of [...levels].sort(byStack)) {
    const distance = Math.abs(level.elevation - elevation);
    if (distance <= LEVEL_MATCH_TOLERANCE + 1e-9 && distance < bestDistance) {
      best = level;
      bestDistance = distance;
    }
  }
  return best;
}

/** `sortOrder` re-ranked by elevation (0 = lowest); levels at equal elevation keep their previous relative order. */
export function rankByElevation(levels: readonly LevelLike[]): { id: string; sortOrder: number }[] {
  return [...levels]
    .sort((a, b) => a.elevation - b.elevation || byStack(a, b))
    .map((l, i) => ({ id: l.id, sortOrder: i }));
}

function byStack(a: LevelLike, b: LevelLike): number {
  return a.sortOrder - b.sortOrder || a.id.localeCompare(b.id);
}

/**
 * The stored placement of a capture space. The client places the room relative to the polygon it submitted; the
 * server re-anchored that polygon by `anchor` (the submitted minimum corner, plus any later B4 origin shifts), so the
 * space origin moves by R_y(rotationY)·anchor and every home-frame corner stays where the client put it.
 */
export function capturePlacement(
  placement: { x: number; z: number; rotationY: number },
  anchor: readonly [number, number],
): { x: number; z: number; rotationY: number } {
  return compensateOriginShift(placement, [0, 0], anchor);
}

export interface ConnectionShape {
  kind: string;
  spaceAId: string;
  spaceBId: string | null;
  openingAId: string | null;
  openingBId: string | null;
}

/**
 * Identity of a connection for the layout diff: the kind plus its two (space, opening) sides, order-free. Two rows with
 * the same key describe the same link, so an unchanged pair keeps its id across layouts.
 */
export function connectionKey(c: ConnectionShape): string {
  const sides = [`${c.spaceAId}|${c.openingAId ?? ''}`, `${c.spaceBId ?? ''}|${c.openingBId ?? ''}`].sort();
  return `${c.kind}#${sides.join('#')}`;
}

/** Order-free identity of a space pair (P3-6 R5: a USER stair blocks the layout's stair between the same two spaces). */
export function unorderedPair(a: string, b: string | null): string {
  return [a, b ?? ''].sort().join('#');
}

/** P3-5a G1: the rows with at least one side among the named spaces; the rest of the home's CAPTURE links are not this layout's business. */
export function connectionsInScope<C extends ConnectionShape>(existing: readonly C[], named: ReadonlySet<string>): C[] {
  return existing.filter((c) => named.has(c.spaceAId) || (c.spaceBId !== null && named.has(c.spaceBId)));
}

/**
 * Declarative diff of CAPTURE connections (§5.3 step 3): existing rows whose key is desired are kept (one per key; a
 * duplicate row is removed), the others are removed, and desired keys without a row are inserted once, in body order.
 */
export function diffConnections<D extends ConnectionShape>(
  existing: readonly (ConnectionShape & { id: string })[],
  desired: readonly D[],
): { keep: string[]; remove: string[]; insert: D[] } {
  const wanted = new Set(desired.map(connectionKey));
  const kept = new Map<string, string>();
  const remove: string[] = [];
  for (const row of existing) {
    const key = connectionKey(row);
    if (wanted.has(key) && !kept.has(key)) kept.set(key, row.id);
    else remove.push(row.id);
  }
  const insert: D[] = [];
  const queued = new Set<string>();
  for (const d of desired) {
    const key = connectionKey(d);
    if (kept.has(key) || queued.has(key)) continue;
    queued.add(key);
    insert.push(d);
  }
  return { keep: [...kept.values()], remove, insert };
}

/** JSON text with object keys sorted at every depth: Postgres `jsonb` does not keep key order, so stored and fresh params compare by this. */
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v !== null && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, sort(x)]))
        : v;
  return JSON.stringify(sort(value));
}

/**
 * P3-6i i3: what a capture layout writes into a CAPTURE stair row after seeding. A seed that a PATCH would refuse (invalid
 * params or over `CONNECTION_PARAMS_MAX_BYTES`) counts as no seed. Returns null when nothing must be written (stored and
 * seed are the same JSON), else `{ params }` where `params: null` clears a previous seed.
 */
export function stairSeedUpdate(stored: unknown, seed: unknown): { params: Record<string, unknown> | null } | null {
  const usable =
    seed !== null && seed !== undefined && Buffer.byteLength(JSON.stringify(seed), 'utf8') <= CONNECTION_PARAMS_MAX_BYTES && stairParamsIssue(seed) === null;
  const next = usable ? (seed as Record<string, unknown>) : null;
  const before = stored === undefined ? null : stored;
  return canonicalJson(before) === canonicalJson(next) ? null : { params: next };
}
