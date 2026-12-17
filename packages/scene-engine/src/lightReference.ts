/**
 * LV-9 Faz 0 (docs/tasks/LV-9-lighting-faz1.md): the fixed reference bedroom used to compare lighting before and after a
 * change. Same room, same furniture, same four cameras and the same three sun positions every time, so two renders or two
 * bakes differ only in the lighting code.
 *
 * Plan coordinates are x right / z down (see `ExteriorLightSchema`). The room is 3.2 m wide (x) and 3.6 m deep (z):
 * wall 0 is the north wall (z = 0), wall 1 the east wall (x = 3.2), wall 2 the south wall (z = 3.6) and wall 3 the west
 * wall (x = 0). The window is on the south wall, so a sun at azimuth 180° shines straight in.
 */
import {
  type ExteriorLight,
  type PlacedItem,
  type RoomDocument,
  type SavedCamera,
  type SceneDocument,
  SCHEMA_VERSION,
  SceneDocumentSchema,
} from '@keyif/scene-schema';

export const LIGHT_REFERENCE_SIZE = { width: 3.2, depth: 3.6, ceilingHeight: 2.7 } as const;

/** The south window: 1.2 m wide, 1.4 m tall, sill 0.9 m. Wall 2 runs from (3.2, 3.6) to (0, 3.6), so x = 1.0 … 2.2. */
export const LIGHT_REFERENCE_WINDOW = { id: 'lref-window', wallIndex: 2, offset: 1.0, width: 1.2, height: 1.4, sillHeight: 0.9 } as const;
/** The door, on the east wall near the window corner (z = 2.7 … 3.5). */
export const LIGHT_REFERENCE_DOOR = { id: 'lref-door', wallIndex: 1, offset: 2.7, width: 0.8, height: 2.05, sillHeight: 0 } as const;

export function lightReferenceRoom(): RoomDocument {
  const { width, depth, ceilingHeight } = LIGHT_REFERENCE_SIZE;
  return {
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    floorPolygon: [
      [0, 0],
      [width, 0],
      [width, depth],
      [0, depth],
    ],
    ceilingHeight,
    openings: [
      { ...LIGHT_REFERENCE_WINDOW, type: 'WINDOW', swing: 'NONE' },
      { ...LIGHT_REFERENCE_DOOR, type: 'DOOR', swing: 'NONE' },
    ],
    capturedObjects: [],
    raisedAreas: [],
    ceilingAreas: [],
  };
}

/** A product the reference scene places: its id, current asset version and size in metres. */
export interface LightReferenceProduct {
  productId: string;
  assetVersion: number;
  width: number;
  depth: number;
  height: number;
}

export interface LightReferenceProducts {
  chandelier: LightReferenceProduct;
  bed?: LightReferenceProduct;
  wardrobe?: LightReferenceProduct;
  rug?: LightReferenceProduct;
}

/** The three sun positions of a day check (local solar time, south window). Elevation 25° is the low morning/evening sun. */
export const LIGHT_REFERENCE_SUN_TIMES = [
  { label: '09:00', azimuth: 120, elevation: 25 },
  { label: '12:00', azimuth: 180, elevation: 45 },
  { label: '16:00', azimuth: 240, elevation: 25 },
] as const;

export const LIGHT_REFERENCE_DEFAULT_SUN: ExteriorLight = { azimuth: 180, elevation: 35, intensity: 1, mode: 'SUN' };

const EYE = 1.6;

/**
 * The four fixed cameras: a wide view from the door corner, the bed looking at the window (backlit), the window looking
 * back into the room (sun patch on the floor and bed), and under the chandelier looking up (bulb marks on the ceiling).
 */
export function lightReferenceCameras(): SavedCamera[] {
  const { width, depth, ceilingHeight } = LIGHT_REFERENCE_SIZE;
  const centre: [number, number, number] = [width / 2, 1.1, depth / 2];
  return [
    { id: 'lref-cam-door', name: 'Kapı köşesi (geniş)', mode: 'ORBIT', position: [width - 0.3, EYE, depth - 0.3], target: [0.6, 1.0, 0.6], fov: 70, aspect: 16 / 9 },
    { id: 'lref-cam-bed', name: 'Yataktan pencereye', mode: 'ORBIT', position: [width / 2, 1.2, 0.5], target: [width / 2, 1.4, depth], fov: 60, aspect: 16 / 9 },
    { id: 'lref-cam-window', name: 'Pencereden odaya', mode: 'ORBIT', position: [width / 2, EYE, depth - 0.25], target: [width / 2, 0.6, 0.8], fov: 65, aspect: 16 / 9 },
    { id: 'lref-cam-ceiling', name: 'Avizenin altından tavana', mode: 'ORBIT', position: [width / 2 + 0.6, 1.3, depth / 2 + 0.6], target: [centre[0], ceilingHeight, centre[2]], fov: 75, aspect: 16 / 9 },
  ];
}

/**
 * The reference scene for `roomId`: chandelier centred on the ceiling, bed against the north wall facing south, wardrobe
 * against the west wall, rug in the middle, the sun at azimuth 180° elevation 35°, and the four cameras. Products that are
 * not given are left out (only the chandelier is required). Front of an item is +z at rotationY 0.
 */
export function lightReferenceScene(roomId: string, products: LightReferenceProducts, exterior: ExteriorLight = LIGHT_REFERENCE_DEFAULT_SUN): SceneDocument {
  const { width, depth, ceilingHeight } = LIGHT_REFERENCE_SIZE;
  const base = (id: string, p: LightReferenceProduct, x: number, y: number, z: number, rotationY: number, anchor: PlacedItem['anchor']): PlacedItem => ({
    id,
    productId: p.productId,
    variantId: null,
    assetVersion: p.assetVersion,
    position: { x, y, z },
    rotationY,
    anchor,
    origin: 'MANUAL',
  });
  const { chandelier, bed, wardrobe, rug } = products;
  const items: PlacedItem[] = [base('lref-chandelier', chandelier, width / 2, ceilingHeight - chandelier.height, depth / 2, 0, 'CEILING')];
  if (bed) items.push(base('lref-bed', bed, width / 2, 0, bed.depth / 2 + 0.02, 0, 'FLOOR'));
  if (wardrobe) items.push(base('lref-wardrobe', wardrobe, wardrobe.depth / 2 + 0.02, 0, 0.3 + wardrobe.width / 2, Math.PI / 2, 'FLOOR'));
  if (rug) items.push(base('lref-rug', rug, width / 2, 0, depth / 2 + 0.3, 0, 'FLOOR'));
  return SceneDocumentSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    roomId,
    items,
    cameras: lightReferenceCameras(),
    lighting: { preset: 'DAYLIGHT', fixtureItemId: 'lref-chandelier', exterior },
  });
}
