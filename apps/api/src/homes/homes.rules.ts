import { ConnectionParamsSchema, type RoomDocument } from '@keyif/scene-schema';

/** P3-0 §5.5 limits per home, counting live rows. */
export const HOME_LIMITS = { levels: 20, spaces: 200, connections: 600 } as const;
/** Largest serialised `params` of a connection, bytes. */
export const CONNECTION_PARAMS_MAX_BYTES = 4096;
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
    if (input.params !== undefined && input.params !== null) return 'STAIR parameters are not supported yet.';
  }
  if (input.params !== undefined && input.params !== null) {
    if (Buffer.byteLength(JSON.stringify(input.params), 'utf8') > CONNECTION_PARAMS_MAX_BYTES) return 'params is too large.';
    if (!ConnectionParamsSchema.safeParse(input.params).success) return `params are not supported for ${input.kind}.`;
  }
  return null;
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
