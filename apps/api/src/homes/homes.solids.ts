import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { createStairSolidChecker, type StairSolidCheck } from '@keyif/scene-engine';
import { homeSpaceView, LIVE_SPACE, roomGeometries } from './homes.service';
import type { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

// ───────────────────────── E22d: solid conflicts of stairs ─────────────────────────

export type SolidStair = { id: string; spaceAId: string; spaceBId: string; params: unknown };
export type SolidInput = Parameters<typeof createStairSolidChecker>[0];

/** The home as the engine reads it (levels and every live space with its room geometry), from the rows of `tx`. */
export async function homeSolidInput(tx: Tx, homeId: string): Promise<SolidInput> {
  const [levels, spaces] = await Promise.all([
    tx.homeLevel.findMany({ where: { homeId }, select: { id: true, sortOrder: true, elevation: true } }),
    tx.homeSpace.findMany({ where: { homeId, ...LIVE_SPACE }, include: { room: { select: { id: true, name: true, ceilingHeight: true } } } }),
  ]);
  const geometry = await roomGeometries(tx, spaces.map((s) => s.room.id));
  // `connections: []` is deliberate: the checker is given each stair's own params, and the shared walls only need rooms and levels;
  // the cast covers the connection list the engine's plan input would otherwise require.
  return { levels, spaces: spaces.map((s) => homeSpaceView(s, geometry.get(s.room.id) ?? null)), connections: [] } as SolidInput;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
/** Capped, stable identifiers only: ids, part names and a rounded witness point. No room geometry is returned. */
function solidDetails(check: StairSolidCheck, connectionId: string | null) {
  const seen = new Set<string>();
  const conflicts: { spaceId: string; obstacleId: string; obstaclePart: string; stairPart: string; kind: string; witness: [number, number, number] }[] = [];
  for (const c of check.conflicts) {
    const key = `${c.spaceId}/${c.obstacleId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (conflicts.length < 5) conflicts.push({ spaceId: c.spaceId, obstacleId: c.obstacleId, obstaclePart: c.obstaclePart, stairPart: c.stairPart.replace(/:\d+/g, ''), kind: c.kind, witness: [round3(c.witness[0]), round3(c.witness[1]), round3(c.witness[2])] });
  }
  return { ...(connectionId && connectionId !== '__draft__' ? { connectionId } : {}), total: seen.size, conflicts };
}
function solidError(check: StairSolidCheck, connectionId: string | null): ConflictException | UnprocessableEntityException {
  if (check.status === 'CONFIRMED_MODEL_INTERSECTION')
    return new ConflictException({ code: 'STAIR_GEOMETRY_CONFLICT', message: 'The stair runs into a wall, column or another solid of the home.', details: solidDetails(check, connectionId) });
  return new UnprocessableEntityException({
    code: 'STAIR_GEOMETRY_UNRESOLVED',
    message: 'The geometry around the stair could not be verified.',
    details: { ...(connectionId && connectionId !== '__draft__' ? { connectionId } : {}), spaceIds: check.unresolvedSpaceIds.slice(0, 5) },
  });
}

/**
 * E22d D3: the complete candidate stair(s) against the walls, columns and shared walls of the home, read inside the home lock
 * transaction (never from client data). 409 STAIR_GEOMETRY_CONFLICT (skipped with `acknowledgeConflicts`) / 422 STAIR_GEOMETRY_UNRESOLVED (never skipped). A stair that has no layout
 * (spaces unplaced, params that do not parse) is left to the other rules.
 */
export async function assertStairSolids(tx: Tx, homeId: string, candidates: readonly SolidStair[], acknowledgeConflicts = false): Promise<void> {
  if (candidates.length === 0) return;
  const check = createStairSolidChecker(await homeSolidInput(tx, homeId));
  for (const c of candidates) {
    const r = check(c);
    if (!r || r.status === 'CLEAR') continue;
    // P3-6n "yine de kaydet": a confirmed solid conflict the user acknowledged does not block; unresolved geometry always does.
    if (acknowledgeConflicts && r.status === 'CONFIRMED_MODEL_INTERSECTION') continue;
    throw solidError(r, c.id);
  }
}

/**
 * E22d D3 placement batch: after the rewrites, every stair of the home is checked on the final state and only the affected ones
 * block: a stair whose endpoint moved, one whose confirmed conflict involves a moved room, or one that was clear before the move.
 * A distant legacy conflict that is unchanged does not freeze the placement. A throw rolls back every room and stair write.
 */
export async function assertPlacementSolids(tx: Tx, homeId: string, before: SolidInput | null, moved: ReadonlySet<string>): Promise<void> {
  if (before === null) return;
  const stairs = await tx.homeConnection.findMany({ where: { homeId, kind: 'STAIR', spaceBId: { not: null } }, select: { id: true, spaceAId: true, spaceBId: true, params: true } });
  const candidates: SolidStair[] = stairs.filter((c) => c.params !== null).map((c) => ({ id: c.id, spaceAId: c.spaceAId, spaceBId: c.spaceBId!, params: c.params }));
  if (candidates.length === 0) return;
  const after = createStairSolidChecker(await homeSolidInput(tx, homeId));
  let pre: ReturnType<typeof createStairSolidChecker> | null = null;
  const wasBefore = (c: SolidStair) => (pre ??= createStairSolidChecker(before))(c);
  for (const c of candidates) {
    const r = after(c);
    if (!r || r.status === 'CLEAR') continue;
    // The stair stands on its lower room: moving that room always re-judges the stair. A moved UPPER room only matters where its own
    // solids are involved, so an unchanged legacy conflict or unresolved state of the stair does not freeze the placement.
    const lowerMoved = moved.has(c.spaceAId);
    if (r.status === 'CONFIRMED_MODEL_INTERSECTION') {
      const involvesMoved = r.conflicts.some((x) => moved.has(x.spaceId));
      if (!lowerMoved && !involvesMoved && wasBefore(c)?.status === 'CONFIRMED_MODEL_INTERSECTION') continue; // unchanged legacy conflict elsewhere in the home
      throw solidError(r, c.id);
    }
    if (lowerMoved) throw solidError(r, c.id);
    if (r.unresolvedSpaceIds.some((id) => moved.has(id)) || moved.has(c.spaceBId)) {
      if (wasBefore(c)?.status === 'UNRESOLVED_EVIDENCE') continue; // unchanged legacy state
      throw solidError(r, c.id);
    }
  }
}

/** The pre-move geometry for `assertPlacementSolids`: only read when the home has a stair that could be affected, else null. */
export async function readHomeSolidInput(tx: Tx, homeId: string): Promise<SolidInput | null> {
  const stairs = await tx.homeConnection.count({ where: { homeId, kind: 'STAIR', spaceBId: { not: null } } });
  return stairs > 0 ? homeSolidInput(tx, homeId) : null;
}
