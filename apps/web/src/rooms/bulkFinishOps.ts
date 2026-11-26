import { isApiError } from '../api/client';
import { DEFAULT_CEILING_KEY, FLOOR_MATERIALS, WALL_MATERIALS } from '../editor/materials';
import type { BulkMaterialRef, HomeDesignApplyBody, HomeDesignApplyOp, HomeDesignApplyPreviewRoom, HomeDesignApplyResult, HomeDesignKept, HomeDesignMember } from './homeDesigns.api';

/**
 * P3-7 S6 (docs/tasks/mobile/P3-7-home-wide-design.md §5.2): the pure parts of the web "Toplu kaplama" (bulk finish) — the op list, the
 * request bodies, the undo rule and the error reading. No React, no store.
 */
export const BULK_OPS: readonly HomeDesignApplyOp[] = ['SET_FLOOR', 'SET_DEFAULT_WALL', 'SET_CEILING', 'SET_BASEBOARD'];

/** The catalogue surface target whose products fit an op (a baseboard is painted like a wall). */
export const surfaceTargetOfOp = (op: HomeDesignApplyOp): 'FLOOR' | 'WALL' | 'CEILING' => (op === 'SET_FLOOR' ? 'FLOOR' : op === 'SET_CEILING' ? 'CEILING' : 'WALL');

/** A zone floor / ceiling zone can keep its own finish; a wall or baseboard has no such zones. */
export const opHasZones = (op: HomeDesignApplyOp): boolean => op === 'SET_FLOOR' || op === 'SET_CEILING';

/**
 * A catalogue pick is a `MaterialRef` whose `key` is the library fallback the scene keeps (the picker of the editor does the same:
 * `productSurfaceRef`), so a room without the product still renders something.
 */
export function productMaterial(op: HomeDesignApplyOp, productId: string, variantId?: string): BulkMaterialRef {
  const key = op === 'SET_FLOOR' ? FLOOR_MATERIALS[0]!.key : op === 'SET_CEILING' ? DEFAULT_CEILING_KEY : (WALL_MATERIALS[0]!.key);
  return { key, productId, ...(variantId ? { variantId } : {}) };
}

export type BulkTarget = { levelId: string; roomIds: string[] } | { levelId?: undefined; roomIds: string[] };

/** The set body of one apply: the target (a level as such, else the chosen rooms) and the versions of the target rooms' existing members. */
export function buildApplyBody(op: HomeDesignApplyOp, value: BulkMaterialRef, target: BulkTarget, members: readonly Pick<HomeDesignMember, 'roomId' | 'designId' | 'version'>[]): HomeDesignApplyBody {
  const ids = new Set(target.roomIds);
  const baseVersions: Record<string, number> = {};
  for (const m of members) if (ids.has(m.roomId)) baseVersions[m.designId] = m.version;
  return { op, value, target: target.levelId ? { levelId: target.levelId } : { roomIds: [...target.roomIds] }, baseVersions };
}

/** The inverse of an apply: the same op restoring every room's previous value, against the versions the apply produced. */
export function buildUndoBody(result: HomeDesignApplyResult): HomeDesignApplyBody {
  const restore: Record<string, unknown> = {};
  const baseVersions: Record<string, number> = {};
  for (const room of result.rooms) {
    restore[room.roomId] = room.previous;
    baseVersions[room.designId] = room.version;
  }
  return { op: result.op, restore, target: { roomIds: result.rooms.map((r) => r.roomId) }, baseVersions };
}

/** "Geri al" stays possible only while every touched design is at the version the apply produced (any further edit moves it). */
export function undoPossible(result: HomeDesignApplyResult, members: readonly Pick<HomeDesignMember, 'designId' | 'version'>[]): boolean {
  return result.rooms.every((room) => members.some((m) => m.designId === room.designId && m.version === room.version));
}

export interface BulkErrorText {
  message: string;
  /** One line per blocked room ("Salon: reason"). */
  lines: string[];
}
type T = (key: string, options?: Record<string, unknown>) => string;

/** A failed apply in plain Turkish: 409 = changed elsewhere, 400 PLACEMENT_BLOCKED = per room, 422 = free colours not open; the rest as everywhere. */
export function bulkErrorText(t: T, error: unknown, roomName: (roomId: string) => string, fallback: (error: unknown) => string): BulkErrorText {
  if (isApiError(error)) {
    if (error.statusCode === 409 && error.code === 'VERSION_CONFLICT') return { message: t('homeDesigns.bulk.errors.VERSION_CONFLICT'), lines: [] };
    if (error.statusCode === 422 && error.code === 'FEATURE_DISABLED') return { message: t('homeDesigns.bulk.errors.FEATURE_DISABLED'), lines: [] };
    if (error.statusCode === 400 && error.code === 'PLACEMENT_BLOCKED') {
      const per = (error.details as { perRoom?: unknown } | undefined)?.perRoom;
      const rooms = Array.isArray(per) ? (per as { roomId?: unknown; code?: unknown }[]) : [];
      return {
        message: t('homeDesigns.bulk.errors.PLACEMENT_BLOCKED'),
        lines: rooms.map((r) => {
          const reason = typeof r.code === 'string' ? t(`apiErrors.${r.code}`, { defaultValue: '' }) : '';
          return t('homeDesigns.bulk.blockedRoom', { name: roomName(String(r.roomId ?? '')), reason: reason || t('homeDesigns.bulk.blockedReason') });
        }),
      };
    }
  }
  return { message: fallback(error), lines: [] };
}

/** "2 duvar, 1 bölge": what a room keeps because it has its own finish (empty parts left out). */
export function keptParts(t: T, kept: HomeDesignKept): string[] {
  return (['walls', 'zones', 'structures', 'baseboardOverrides'] as const).flatMap((key) => (kept[key] > 0 ? [t(`homeDesigns.bulk.keptParts.${key}`, { count: kept[key] })] : []));
}
export const keptTotal = (kept: HomeDesignKept): number => kept.zones + kept.walls + kept.structures + kept.baseboardOverrides;
export function sumKept(rooms: readonly { kept: HomeDesignKept }[]): HomeDesignKept {
  return rooms.reduce((sum, r) => ({ zones: sum.zones + r.kept.zones, walls: sum.walls + r.kept.walls, structures: sum.structures + r.kept.structures, baseboardOverrides: sum.baseboardOverrides + r.kept.baseboardOverrides }), { zones: 0, walls: 0, structures: 0, baseboardOverrides: 0 });
}

export type BulkRoomState = 'changes' | 'same' | 'blocked';
/** One dialog row from a dry-run room: blocked wins, then "already the same", else it changes. */
export const roomState = (room: HomeDesignApplyPreviewRoom): BulkRoomState => (room.block ? 'blocked' : room.changed ? 'changes' : 'same');
/** "Uygula" needs a finished dry run, no blocked room, and at least one room that changes. */
export const canApply = (rooms: readonly HomeDesignApplyPreviewRoom[] | undefined): boolean =>
  rooms !== undefined && rooms.length > 0 && rooms.every((r) => !r.block) && rooms.some((r) => r.changed);
