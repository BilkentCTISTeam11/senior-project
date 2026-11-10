import { StairParamsSchema } from '@keyif/scene-schema';
import { defaultStairSpaces as engineDefaultStairSpaces, homeStairs, stairRoomEligible, stairSpaceFloorY, type HomePlanInput, type HomeStairsInput, type StairEditorContext, type StairRoomSpace, type StairType } from '@keyif/scene-engine';
import type { HomeDetail, HomeSpaceView } from './homeCapture.api';

/** P3-6c c2a: what the home screen's staircase card and the editor's pickers need from the home. Pure. */
export const stairContext = (home: HomeDetail) => home as unknown as StairEditorContext;

/** A space a stair can start or end in: placed, openable and with a drawn floor. (`placed` missing counts as placed.) */
export const stairEligible = (s: HomeSpaceView): boolean =>
  (s as { placed?: boolean }).placed !== false && !s.room.invalid && s.room.floorPolygon.length >= 3;

/** Levels (by `sortOrder`) that hold at least one eligible space, with those spaces by room name. */
export function eligibleLevels(home: HomeDetail, locale?: string) {
  return [...home.levels].sort((a, b) => a.sortOrder - b.sortOrder)
    .map((level) => ({ level, spaces: home.spaces.filter((s) => s.levelId === level.id && stairEligible(s)).sort((a, b) => a.room.name.localeCompare(b.room.name, locale)) }))
    .filter((l) => l.spaces.length > 0);
}
export const canAddStair = (home: HomeDetail): boolean => eligibleLevels(home).length >= 2;
export const showStairCard = (home: HomeDetail): boolean => home.levels.length >= 2 || home.connections.some((c) => c.kind === 'STAIR');

/**
 * P3-6k: a stair starts in a stair room: kind STAIR_HALL, or a room where a stair was scanned (`room.hasCapturedStairs`, derived
 * by the server; the generated client types do not carry it yet).
 */
export const isStairRoom = (s: HomeSpaceView): boolean => stairRoomEligible(s as unknown as StairRoomSpace);

/** The spaces a new stair starts with: a stair room first (by level, one no stair starts in yet), else the lowest level's first room (the editor then says "no stairs here"). */
export function defaultStairSpaces(home: HomeDetail): { lowerSpaceId: string | null; upperSpaceId: string | null } {
  return engineDefaultStairSpaces(home as unknown as HomePlanInput);
}

/** A stair the scan layout seeded (`source` CAPTURE) with measurements is an estimate until the user saves it (a PATCH turns it USER). */
export const isEstimatedStair = (c: { kind: string; source?: string; params: unknown }): boolean => c.kind === 'STAIR' && c.source === 'CAPTURE' && c.params !== null && c.params !== undefined;

export interface StairRow {
  id: string;
  lowerName: string | null;
  upperName: string | null;
  hasParams: boolean;
  type: StairType | null;
  riserCount: number | null;
  widthCm: number | null;
  warnings: number;
  /** `isEstimatedStair`: shown as "Tahmini (taramadan)". */
  seeded: boolean;
}
/** STAIR connections as card rows, in a stable order (lower floor, then id) that a PATCH re-ordering A/B does not change. */
export function stairRows(home: HomeDetail): StairRow[] {
  const ctx = stairContext(home);
  const name = (id: string | null) => home.spaces.find((s) => s.id === id)?.room.name ?? null;
  // P3-6h h3.3: the count is HomeStair.warnings (comfort, overlap, ...) without the info notes (floor mismatch).
  const derived = new Map(homeStairs(home as unknown as HomeStairsInput).map((s) => [s.connectionId, s]));
  return home.connections.filter((c) => c.kind === 'STAIR').map((c) => {
    const parsed = StairParamsSchema.safeParse(c.params);
    const lowerY = stairSpaceFloorY(ctx, c.spaceAId);
    const upperY = stairSpaceFloorY(ctx, c.spaceBId);
    const warnings = parsed.success && lowerY !== null && upperY !== null ? (derived.get(c.id)?.warnings.filter((w) => w.severity !== 'info').length ?? 0) : 0;
    return {
      row: {
        id: c.id, lowerName: name(c.spaceAId), upperName: name(c.spaceBId), hasParams: parsed.success,
        type: parsed.success ? parsed.data.type : null, riserCount: parsed.success ? (parsed.data.steps?.length ?? parsed.data.riserCount) : null,
        widthCm: parsed.success ? Math.round(parsed.data.width * 100) : null, warnings, seeded: isEstimatedStair(c),
      } satisfies StairRow,
      y: lowerY ?? 0,
    };
  }).sort((a, b) => a.y - b.y || a.row.id.localeCompare(b.row.id)).map((r) => r.row);
}
