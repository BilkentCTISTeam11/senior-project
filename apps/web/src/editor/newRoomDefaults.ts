import {
  DEFAULT_DOOR_FAMILY_PRODUCT_IDS,
  DEFAULT_DOOR_PRODUCT_ID,
  effectiveFit,
  openingHoleOf,
  type OpeningFit,
  wallsOf,
  WALL_THICKNESS,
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

/** Scan (measured) rooms choose among the three leaf widths; every other room takes the 86 cm default and resizes the hole. */
export const isScanSource = (source: RoomSource): boolean => source === 'CAPTURE';

/** The door product ids the batch fetch asks for (the spot is added by the caller when its own gate passes). */
export const doorProductIdsFor = (source: RoomSource): readonly string[] =>
  isScanSource(source) ? DEFAULT_DOOR_FAMILY_PRODUCT_IDS : [DEFAULT_DOOR_PRODUCT_ID];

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

/** A default door may be applied: a member of the default size family, available, a DOOR product with an opening spec. */
export function usableDefaultDoor(product: EditorProduct | undefined): product is EditorProduct {
  return (
    !!product &&
    DEFAULT_DOOR_FAMILY_PRODUCT_IDS.includes(product.id) &&
    product.available !== false &&
    product.opening?.openingType === 'DOOR'
  );
}

/** The wall length, depth, ceiling and neighbours an opening's resize is checked against (as the "Kapı & pencere" cards do). */
export function openingFitContext(room: NonNullable<EditorState['room']>, opening: AnyOpening): OpeningFitContext {
  const interior = inInteriorWall(opening);
  const walls = wallsOf(room.floorPolygon);
  const host = interior ? (room.structures ?? []).find((s) => s.kind === 'WALL' && s.id === opening.structureId) : undefined;
  const wallLength = interior ? (host?.width ?? 0) : (walls[opening.wallIndex]?.length ?? 0);
  const siblings = allOpeningsOf(room).filter(
    (x) =>
      x.id !== opening.id &&
      (interior ? inInteriorWall(x) && x.structureId === opening.structureId : !inInteriorWall(x) && x.wallIndex === opening.wallIndex),
  );
  // CV2-16g1b-1a-ii: a pocket door needs the wall's depth (an outer wall is `WALL_THICKNESS`, an interior wall its own `depth`).
  // CV2-16g1b-1c: an interior wall has two faces; a SURFACE door there keeps OUTWARD (face 1) in `effectiveFit`.
  return {
    wallLength,
    ceilingHeight: room.ceilingHeight,
    siblings,
    wallDepth: interior ? (host?.depth ?? WALL_THICKNESS) : WALL_THICKNESS,
    ...(interior ? { interiorWall: true } : {}),
  };
}

/** An `ApiError` 409 (duck-typed: this module stays free of the API client's imports). */
const isConflict = (e: unknown): boolean => typeof e === 'object' && e !== null && (e as { statusCode?: unknown }).statusCode === 409;

/** The editor's pick-product call (`useApplyOpeningProduct`). */
export type ApplyOpeningProduct = (input: {
  openingId: string;
  product: EditorProduct | null;
  patch?: OpeningProductPatch | null;
  history?: boolean;
}) => Promise<void>;

export interface DoorDefaultsResult {
  applied: number;
  skipped: number;
  /** A 409 stopped the remaining doors (no retry). */
  conflict: boolean;
}

/** How close (m) a scan's measured hole and a family member's outer size have to be for the member to be used without a free resize. */
export const SCAN_DOOR_TOLERANCE = 0.05;

/**
 * Which default door goes into `opening`, and how it fits. Templates and configurator rooms take the 86 cm default and resize the hole
 * (`effectiveFit`, refused when it would not pass `validateOpeningResize`). A scan's hole is a measurement and is not resized
 * arbitrarily: the family member (76/86/96) whose outer width is closest is used only when |outer - hole width| is within
 * `SCAN_DOOR_TOLERANCE` and the fit is EXACT or FIT (so the height fits too, never RESIZE); otherwise the door is skipped.
 */
export function chooseDefaultDoor(
  products: readonly EditorProduct[],
  scan: boolean,
  opening: AnyOpening,
  context: OpeningFitContext,
): { product: EditorProduct; fit: OpeningFit } | { skip: string } {
  // CV2-16g1b-1a-ii: a default door is a hinged leaf; a product with a slide mode (barn, pocket, sürme) is never chosen for one.
  const candidates = (scan ? products : products.filter((p) => p.id === DEFAULT_DOOR_PRODUCT_ID)).filter((p) => !p.opening?.slideMode);
  const fits = candidates.flatMap((product) =>
    product.opening ? [{ product, fit: effectiveFit(product.opening, product, opening, context) }] : [],
  );
  if (fits.length === 0) return { skip: 'no door product' };
  if (!scan) {
    const only = fits[0]!;
    return only.fit.state === 'TYPE_MISMATCH' || only.fit.blocked ? { skip: only.fit.blocked ?? only.fit.state } : only;
  }
  const near = fits
    .filter(({ product, fit }) =>
      (fit.state === 'EXACT' || fit.state === 'FIT') && !fit.blocked && Math.abs(openingHoleOf(product.opening, product).width - opening.width) <= SCAN_DOOR_TOLERANCE + 1e-9)
    .sort((a, b) => Math.abs(openingHoleOf(a.product.opening, a.product).width - opening.width) - Math.abs(openingHoleOf(b.product.opening, b.product).width - opening.width));
  return near[0] ?? { skip: 'no leaf width within 5 cm of the measured hole' };
}

/**
 * CV2-19 C step 3: fits a default door into each DOOR opening that has no product, one at a time, through the same server path as
 * "Ürünle değiştir" (`apply` = `useApplyOpeningProduct`), outside undo history. A door is skipped (and logged in dev) when
 * `chooseDefaultDoor` finds none or its own call fails; a 409 stops the rest. Structure (interior) doors are included.
 */
export async function applyDefaultDoors(deps: {
  products: readonly EditorProduct[];
  scan: boolean;
  getState: () => Pick<EditorState, 'room' | 'scene' | 'draftOpeningId'>;
  apply: ApplyOpeningProduct;
  live: () => boolean;
  log?: (message: string) => void;
}): Promise<DoorDefaultsResult> {
  const log = deps.log ?? (() => undefined);
  const result: DoorDefaultsResult = { applied: 0, skipped: 0, conflict: false };
  const ids = allOpeningsOf(deps.getState().room)
    .filter((o) => o.type === 'DOOR')
    .map((o) => o.id);
  for (const id of ids) {
    if (!deps.live()) break;
    // The room and scene are read fresh: every applied door replaced them with the server's document.
    const { room, scene, draftOpeningId } = deps.getState();
    const opening = allOpeningsOf(room).find((o) => o.id === id);
    if (!room || !scene || !opening || opening.type !== 'DOOR') continue;
    if (id === draftOpeningId || (scene.openings ?? []).some((f) => f.openingId === id && f.productId)) continue;
    const choice = chooseDefaultDoor(deps.products, deps.scan, opening, openingFitContext(room, opening));
    if ('skip' in choice) {
      result.skipped += 1;
      log(`default door skipped for ${id}: ${choice.skip}`);
      continue;
    }
    try {
      await deps.apply({ openingId: id, product: choice.product, patch: choice.fit.patch, history: false });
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
