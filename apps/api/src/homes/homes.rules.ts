import { CONNECTION_PARAMS_MAX_BYTES, connectionParamsSchemaFor, isRadialStairType, StairParamsSchema, type RoomDocument } from '@keyif/scene-schema';

/**
 * P3-0 §5.5 limits per home, counting live rows. P3-quota §2: `rooms` (30) is the cap that bites; `spaces` stays as an
 * inert backstop for other writers (live spaces are live rooms, so the rooms cap is reached first).
 */
export const HOME_LIMITS = { levels: 20, spaces: 200, connections: 600, rooms: 30 } as const;
export { CONNECTION_PARAMS_MAX_BYTES };
/** Smallest floor-height difference of a STAIR's two spaces, metres (P3-6 §5 R7). */
export const STAIR_MIN_RISE = 0.1;
/** P3-8c §4: the user's estimate of the outer wall thickness, metres. */
export const HOME_OUTER_WALL_MIN = 0.05;
export const HOME_OUTER_WALL_MAX = 1.0;
export const DEFAULT_LEVEL_NAME = 'Zemin kat';

export type ConnectionKindValue = 'DOOR' | 'OPENING' | 'STAIR' | 'RAMP' | 'LIFT';

export interface ConnectionInput {
  kind: ConnectionKindValue;
  spaceAId: string;
  spaceBId?: string | null;
  openingAId?: string | null;
  openingBId?: string | null;
  params?: unknown;
}

/** Shape rules of a connection that need no database (P3-0 §5.5). Returns an error message or null. */
export function connectionShapeError(input: ConnectionInput): string | null {
  const b = input.spaceBId ?? null;
  if (b !== null && b === input.spaceAId) return 'A connection needs two different spaces.';
  if ((input.openingBId ?? null) !== null && b === null)
    return 'openingBId needs spaceBId.';
  if (input.kind === 'DOOR' || input.kind === 'OPENING') {
    if (!input.openingAId) return `${input.kind} needs openingAId.`;
    if (b !== null && !input.openingBId) return `${input.kind} between two spaces needs openingBId.`;
  }
  if (input.kind === 'STAIR') {
    if (b === null) return 'STAIR needs both spaces.';
    if (input.openingAId || input.openingBId) return 'STAIR takes no openings.';
  }
  if (input.params !== undefined && input.params !== null) {
    if (Buffer.byteLength(JSON.stringify(input.params), 'utf8') > CONNECTION_PARAMS_MAX_BYTES) return 'params is too large.';
    if (!connectionParamsSchemaFor(input.kind).safeParse(input.params).success)
      return input.kind === 'STAIR' ? 'STAIR params are invalid.' : `params are not supported for ${input.kind}.`;
  }
  return null;
}

/** First problem of STAIR params with its zod field path (`steps.3.rise`), or null when valid (P3-6 §5 R6). */
export function stairParamsIssue(params: unknown): { path: string; message: string } | null {
  const result = StairParamsSchema.safeParse(params);
  if (result.success) return null;
  const issue = result.error.issues[0]!;
  return { path: issue.path.join('.'), message: issue.message };
}

/**
 * P3-6e R4 / P3-6f: newer stored STAIR params must not be overwritten by older-version params. Returns the two versions
 * when the sent params are older than the stored ones, else null. Not a downgrade: a deliberate switch from a radial
 * stair (version 3) to a linear type at version 1 or 2 (an old reader opens radial params read-only, so it cannot make this edit).
 */
export function stairParamsDowngrade(stored: unknown, sent: unknown): { stored: number; sent: number } | null {
  const sv = (stored as { version?: unknown } | null)?.version;
  const nv = (sent as { version?: unknown } | null | undefined)?.version;
  if (typeof sv !== 'number' || typeof nv !== 'number' || nv >= sv) return null;
  const st = (stored as { type?: unknown }).type;
  const nt = (sent as { type?: unknown }).type;
  if (sv === 3 && nv <= 2 && typeof st === 'string' && isRadialStairType(st) && typeof nt === 'string' && !isRadialStairType(nt)) return null;
  return { stored: sv, sent: nv };
}

/** Orders a STAIR's two spaces by floor height: lower → A, upper → B. Returns null when the difference is too small. */
export function orderStairSpaces<T extends { floorHeight: number }>(a: T, b: T): { lower: T; upper: T } | null {
  if (Math.abs(a.floorHeight - b.floorHeight) < STAIR_MIN_RISE - 1e-9) return null;
  return a.floorHeight < b.floorHeight ? { lower: a, upper: b } : { lower: b, upper: a };
}

/** Every opening id of a room document: wall openings and interior-wall (structure) openings. */
export function openingIdsOf(document: Pick<RoomDocument, 'openings' | 'structureOpenings'>): Set<string> {
  return new Set([...document.openings.map((o) => o.id), ...(document.structureOpenings ?? []).map((o) => o.id)]);
}

export interface ConnectionOpeningRef {
  id: string;
  spaceAId: string;
  spaceBId: string | null;
  openingAId: string | null;
  openingBId: string | null;
}

/**
 * B5: the connections of `spaceId` whose opening on that space no longer exists in the room. Each entry says which
 * side(s) to clear; the connection itself is kept and marked stale.
 */
export function prunedOpenings(
  spaceId: string,
  connections: readonly ConnectionOpeningRef[],
  liveOpeningIds: ReadonlySet<string>,
): { id: string; clearA: boolean; clearB: boolean }[] {
  const out: { id: string; clearA: boolean; clearB: boolean }[] = [];
  for (const c of connections) {
    const clearA = c.spaceAId === spaceId && c.openingAId !== null && !liveOpeningIds.has(c.openingAId);
    const clearB = c.spaceBId === spaceId && c.openingBId !== null && !liveOpeningIds.has(c.openingBId);
    if (clearA || clearB) out.push({ id: c.id, clearA, clearB });
  }
  return out;
}

/** Moves `id` to `target` in a list ordered by sortOrder and returns the contiguous new order (0..n-1). */
export function reorderLevels<T extends { id: string; sortOrder: number }>(
  levels: readonly T[],
  id: string,
  target: number,
): { id: string; sortOrder: number }[] {
  const ordered = [...levels].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
  const from = ordered.findIndex((l) => l.id === id);
  if (from < 0) throw new Error(`level ${id} not in list`);
  const [moved] = ordered.splice(from, 1);
  const to = Math.max(0, Math.min(ordered.length, Math.trunc(target)));
  ordered.splice(to, 0, moved!);
  return ordered.map((l, i) => ({ id: l.id, sortOrder: i }));
}
