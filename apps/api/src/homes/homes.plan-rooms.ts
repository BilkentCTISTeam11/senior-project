import { RoomDocumentSchema, SceneDocumentSchema, toCaptureKey, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { itemDims, paramDimsOfSpec, type GeometricSize, type ParamDims } from '@keyif/scene-engine';
import { paramSpecOf } from '../catalog/param-spec';

/**
 * PRO-V2-11 (docs/tasks/pro/PRO-V2-11-ceiling-plan.md §2): the pure half of `GET /homes/:id/plan-rooms` and `GET /home-designs/:id/plan-rooms`.
 * The service reads slices of the stored rooms and designs (`HomesService.planRoomsIn`); this turns them into what a plan sheet draws from.
 *
 * `document` and `scene` are what the engine takes: `effectiveRoom(document, scene)`, and `effectiveCapturedObjects` with `scene.itemIds`.
 * Nothing here validates a placement or adds up a cost. The slices are parsed per room, so one that cannot be read costs only its own part of
 * its own room, and `invalid` says so.
 */

export const PLAN_ROOMS_FORMAT = 'home-plan-rooms@1';

type Json = Record<string, unknown>;

/** One placed space as the query returns it: unvalidated slices, a key that is not stored as null. */
export interface PlanRoomRow {
  spaceId: string;
  roomId: string;
  document: unknown;
  /** The set's live design of the room; null without one, and always on the home's own read. */
  designId: string | null;
  /** `schemaVersion`, `designZones`, `capturedEdits`, the `items` that may be on the ceiling, and the ids of all the items (`itemIds`). */
  scene: unknown;
}

/** A placed item with its size in metres, as the furniture plan sizes one: two items of one product can differ. */
export type PlanItem = PlacedItem & { w: number; d: number; h: number };

export interface PlanScene<I = PlanItem> extends Pick<SceneDocument, 'designZones' | 'capturedEdits'> {
  /** Only what hangs from the ceiling itself, and in the answer only with a known product. */
  items: I[];
  /** Of ALL the items: a scanned light is hidden by a replacement only while the replacing item is there, wherever that one stands. */
  itemIds: string[];
}

export interface PlanRoom<I = PlacedItem> {
  spaceId: string;
  roomId: string;
  designId: string | null;
  /** What is stored but could not be read, and is null here. When neither half can be read it says DOCUMENT. */
  invalid: 'DOCUMENT' | 'SCENE' | null;
  document: RoomDocument | null;
  scene: PlanScene<I> | null;
  /** As on the furniture plan: ceiling items whose product is no longer in the catalogue. They are not in `scene.items`. */
  skipped: { unknownProduct: number };
}

/** The catalogue row of a product, only what a plan needs. */
export interface PlanProductRow {
  id: string;
  width: number;
  depth: number;
  height: number;
  fixtureType: string;
  category: { slug: string };
  paramSpec: Parameters<typeof paramSpecOf>[0];
}

/** What one product of the ceiling items is; its name, vendor and price stay here. */
export interface PlanProduct {
  productId: string;
  fixtureType: string;
  categorySlug: string | null;
}

export interface PlanRoomsBody {
  format: typeof PLAN_ROOMS_FORMAT;
  rooms: PlanRoom<PlanItem>[];
  products: PlanProduct[];
}

const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);
/** `jsonb_build_object` writes a key that is not stored as null; the schemas' optional and defaulted fields want it absent. */
const withoutNulls = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));

/** What a plan draws of a scanned light: no colour, picture or model. */
const LIGHT_KEYS = ['id', 'category', 'rawCategory', 'anchor', 'width', 'depth', 'height', 'position', 'rotationY', 'visible'] as const;
const lightOf = (o: unknown) => (isObject(o) ? withoutNulls(Object.fromEntries(LIGHT_KEYS.map((k) => [k, o[k] ?? null]))) : o);

/** False only for an object that is certainly not a light, so a broken entry fails the parse instead of vanishing. */
function mayBeLight(o: unknown): boolean {
  if (!isObject(o) || typeof o.category !== 'string') return true;
  const key = toCaptureKey(o.category, undefined, typeof o.rawCategory === 'string' ? o.rawCategory : undefined);
  return key === 'lighting' || key.startsWith('lighting.');
}

function documentOf(raw: unknown): RoomDocument | null {
  if (!isObject(raw)) return null;
  const slice = withoutNulls(raw);
  if (Array.isArray(slice.capturedObjects)) slice.capturedObjects = slice.capturedObjects.filter(mayBeLight).map(lightOf);
  // raw-room: the answer has the room and the design apart; the reader merges them (`effectiveRoom(document, scene)`).
  const parsed = RoomDocumentSchema.safeParse(slice);
  return parsed.success ? parsed.data : null;
}

const SceneSliceSchema = SceneDocumentSchema.pick({ schemaVersion: true, items: true, capturedEdits: true, designZones: true });

/** The name of a zone is text somebody typed; no geometry reads it. */
function withoutName<Z extends object>(zone: Z): Z {
  const { name: _name, ...rest } = zone as Z & { name?: unknown };
  return rest as Z;
}

function sceneOf(raw: unknown): PlanScene<PlacedItem> | null {
  if (!isObject(raw)) return null;
  const parsed = SceneSliceSchema.safeParse(withoutNulls(raw));
  if (!parsed.success) return null;
  const { designZones, capturedEdits, items } = parsed.data;
  return {
    ...(designZones ? { designZones: designZones.map(withoutName) } : {}),
    ...(capturedEdits ? { capturedEdits } : {}),
    items: items.filter((i) => i.anchor === 'CEILING' && i.parentItemId === undefined),
    itemIds: (Array.isArray(raw.itemIds) ? raw.itemIds : []).filter((id): id is string => typeof id === 'string'),
  };
}

export function planRoomOf(row: PlanRoomRow): PlanRoom {
  const document = documentOf(row.document);
  const scene = row.designId === null ? null : sceneOf(row.scene);
  return {
    spaceId: row.spaceId, roomId: row.roomId, designId: row.designId,
    invalid: !document ? 'DOCUMENT' : row.designId !== null && !scene ? 'SCENE' : null,
    document, scene, skipped: { unknownProduct: 0 },
  };
}

/** The products of all the ceiling items, each once. */
export const planRoomProductIds = (rooms: readonly PlanRoom[]): string[] => [...new Set(rooms.flatMap((r) => r.scene?.items ?? []).map((i) => i.productId))];

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * The answer: every item with its size, and the products once, in the order the items name them. The size is the furniture plan's: the listed one
 * (every catalogue row has one: `products_dims_positive_finite`) with a configuration or a stretch on top (`itemDims`). An off-platform item
 * (PRO-V1-8) has the size of the owner's row, and the size it was saved with once that row is deleted.
 */
export function planRoomsBody(rooms: readonly PlanRoom[], rows: readonly PlanProductRow[], external: ReadonlyMap<string, GeometricSize>): PlanRoomsBody {
  const sizes = new Map<string, GeometricSize & ParamDims>(external);
  for (const r of rows) sizes.set(r.id, { width: r.width, depth: r.depth, height: r.height, ...paramDimsOfSpec(paramSpecOf(r.paramSpec)) });
  const listed = new Map(rows.map((r) => [r.id, r]));
  const products = new Map<string, PlanProduct>();
  return {
    format: PLAN_ROOMS_FORMAT,
    rooms: rooms.map((room) => {
      if (!room.scene) return { ...room, scene: null };
      const items = room.scene.items.flatMap((item): PlanItem[] => {
        const size = itemDims(item, sizes);
        if (!size) return [];
        const p = listed.get(item.productId);
        products.set(item.productId, { productId: item.productId, fixtureType: p?.fixtureType ?? 'NONE', categorySlug: p?.category.slug ?? null });
        return [{ ...item, w: round3(size.width), d: round3(size.depth), h: round3(size.height) }];
      });
      return { ...room, scene: { ...room.scene, items }, skipped: { unknownProduct: room.scene.items.length - items.length } };
    }),
    products: [...products.values()],
  };
}
