import {
  DEFAULT_DOOR_PRODUCT_ID,
  DEFAULT_FLOOR_SURFACE_PRODUCT_ID,
  DEFAULT_WALL_SURFACE_PRODUCT_ID,
  effectiveFit,
  wallsOf,
  type OpeningFitContext,
} from '@keyif/scene-engine';
import { type RoomOpening, type RoomSource, type StructureOpening } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { type EditorState } from './editor.store';
import { type AnyOpening, type OpeningProductPatch } from './useOpeningsPersist';

// Local copies of the two tiny `useOpeningsPersist` helpers: this module stays free of that hook module's imports (rooms API, i18n).
const inInteriorWall = (o: AnyOpening): o is Extract<AnyOpening, { structureId: string }> => 'structureId' in o;
const allOpeningsOf = (room: { openings: RoomOpening[]; structureOpenings?: StructureOpening[] } | null): AnyOpening[] =>
  room ? [...room.openings, ...(room.structureOpenings ?? [])] : [];

/**
 * CV2-19 C (+ §G1): the sources of a room that gets the catalogue defaults for its walls, floor and doors: a template, the
 * configurator (as for the default spots) and a scan. The default SPOTS keep their own narrower gate (`defaultSpotsEligible`, no scans).
 */
export const NEW_ROOM_DEFAULT_SOURCES: ReadonlySet<RoomSource> = new Set([
  'TEMPLATE',
  'CONFIGURATOR_RECT',
  'CONFIGURATOR_POLYGON',
  'CAPTURE',
]);

/** The ids the one batch fetch asks for (the spot is added by the caller when its own gate passes). */
export const NEW_ROOM_DEFAULT_PRODUCT_IDS = [
  DEFAULT_WALL_SURFACE_PRODUCT_ID,
  DEFAULT_FLOOR_SURFACE_PRODUCT_ID,
  DEFAULT_DOOR_PRODUCT_ID,
] as const;

/**
 * The ONE shared new-room-defaults gate, evaluated once before any step: the `?newRoom=1` intent is checked by the caller; here a
 * design that is still empty and unsaved since creation (version 1, no items), editable, from a template, the configurator or a scan.
 */
export function newRoomDefaultsEligible(
  store: Pick<EditorState, 'designId' | 'room' | 'scene' | 'version' | 'readOnly'>,
  designId: string,
): boolean {
  return (
    store.designId === designId &&
    !store.readOnly &&
    store.version === 1 &&
    !!store.room &&
    NEW_ROOM_DEFAULT_SOURCES.has(store.room.source) &&
    !!store.scene &&
    store.scene.items.length === 0
  );
}

/** A default surface may be applied: the expected, available surface product of the right target. Anything else is skipped. */
export function usableSurfaceDefault(
  product: EditorProduct | undefined,
  expectedId: string,
  target: 'FLOOR' | 'WALL',
): product is EditorProduct {
  return (
    !!product &&
    product.id === expectedId &&
    product.available !== false &&
    product.kind === 'SURFACE' &&
    !!product.surface?.targets.includes(target)
  );
}

/** The default door may be applied: the expected, available DOOR product with an opening spec. */
export function usableDefaultDoor(product: EditorProduct | undefined): product is EditorProduct {
  return (
    !!product &&
    product.id === DEFAULT_DOOR_PRODUCT_ID &&
    product.available !== false &&
    product.opening?.openingType === 'DOOR'
  );
}

/** The wall length, ceiling and neighbours an opening's resize is checked against (as the "Kapı & pencere" cards do). */
export function openingFitContext(room: NonNullable<EditorState['room']>, opening: AnyOpening): OpeningFitContext {
  const interior = inInteriorWall(opening);
  const walls = wallsOf(room.floorPolygon);
  const wallLength = interior
    ? ((room.structures ?? []).find((s) => s.kind === 'WALL' && s.id === opening.structureId)?.width ?? 0)
    : (walls[opening.wallIndex]?.length ?? 0);
  const siblings = allOpeningsOf(room).filter(
    (x) =>
      x.id !== opening.id &&
      (interior ? inInteriorWall(x) && x.structureId === opening.structureId : !inInteriorWall(x) && x.wallIndex === opening.wallIndex),
  );
  return { wallLength, ceilingHeight: room.ceilingHeight, siblings };
}

/** An `ApiError` 409 (duck-typed: this module stays free of the API client's imports). */
const isConflict = (e: unknown): boolean => typeof e === 'object' && e !== null && (e as { statusCode?: unknown }).statusCode === 409;

/** The editor's pick-product call (`useApplyOpeningProduct`). */
export type ApplyOpeningProduct = (input: {
  openingId: string;
  product: EditorProduct | null;
  patch?: OpeningProductPatch | null;
}) => Promise<void>;

export interface DoorDefaultsResult {
  applied: number;
  skipped: number;
  /** A 409 stopped the remaining doors (no retry). */
  conflict: boolean;
}

/**
 * CV2-19 C step 3: fits the default door into each DOOR opening that has no product, one at a time, through the same server path as
 * "Ürünle değiştir" (`apply` = `useApplyOpeningProduct`). A door is skipped (and logged in dev) when `effectiveFit` refuses it
 * (which includes `validateOpeningResize`) or its own call fails; a 409 stops the rest. Structure (interior) doors are included.
 */
export async function applyDefaultDoors(deps: {
  product: EditorProduct;
  getState: () => Pick<EditorState, 'room' | 'scene' | 'draftOpeningId'>;
  apply: ApplyOpeningProduct;
  live: () => boolean;
  log?: (message: string) => void;
}): Promise<DoorDefaultsResult> {
  const log = deps.log ?? (() => undefined);
  const result: DoorDefaultsResult = { applied: 0, skipped: 0, conflict: false };
  const start = deps.getState();
  const ids = allOpeningsOf(start.room)
    .filter((o) => o.type === 'DOOR')
    .map((o) => o.id);
  for (const id of ids) {
    if (!deps.live()) break;
    // The room and scene are read fresh: every applied door replaced them with the server's document.
    const { room, scene, draftOpeningId } = deps.getState();
    const opening = allOpeningsOf(room).find((o) => o.id === id);
    if (!room || !scene || !opening || opening.type !== 'DOOR') continue;
    if (id === draftOpeningId || (scene.openings ?? []).some((f) => f.openingId === id && f.productId)) continue;
    const fit = effectiveFit(deps.product.opening!, deps.product, opening, openingFitContext(room, opening));
    if (fit.state === 'TYPE_MISMATCH' || fit.blocked) {
      result.skipped += 1;
      log(`default door skipped for ${id}: ${fit.blocked ?? fit.state}`);
      continue;
    }
    try {
      await deps.apply({ openingId: id, product: deps.product, patch: fit.patch });
      result.applied += 1;
    } catch (e) {
      if (isConflict(e)) {
        result.conflict = true;
        log(`default doors stopped by a 409 at ${id}`);
        break;
      }
      result.skipped += 1;
      log(`default door failed for ${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return result;
}
