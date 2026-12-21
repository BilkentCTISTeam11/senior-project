// S4.4 held-out fixtures: products (with fixture-only appearance metadata), rooms of shapes not used in S4.1-S4.3 and scenario facts.
import type { RoomDocument, RoomOpening, RoomZone, Vec2 } from '@keyif/scene-schema';

export interface FixtureProduct {
  readonly productId: string;
  readonly categorySlug: string;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  /** Fixture metadata authored for this benchmark. It is not catalogue data and says nothing about the real catalogue. */
  readonly materials: readonly string[];
  readonly colours: readonly string[];
  readonly styleTags: readonly string[];
}
const p = (productId: string, categorySlug: string, width: number, depth: number, height: number, tags: [string[], string[], string[]] = [[], [], []]): FixtureProduct =>
  ({ productId, categorySlug, width, depth, height, materials: tags[0], colours: tags[1], styleTags: tags[2] });

export const PRODUCTS_V2: readonly FixtureProduct[] = [
  p('sofa3', 'kanepe', 2.1, 0.95, 0.85, [['fabric'], ['grey'], ['modern']]),
  p('sofa-compact', 'kanepe', 1.7, 0.9, 0.85, [['fabric'], ['grey'], ['modern']]),
  p('arm', 'berjer', 0.8, 0.8, 0.85, [['oak', 'fabric'], ['grey'], ['modern']]),
  p('coffee', 'sehpa', 1.0, 0.55, 0.4, [['oak'], ['oak'], ['modern']]),
  p('coffee-small', 'sehpa', 0.6, 0.6, 0.4),
  p('rug', 'hali', 2.2, 1.6, 0.02),
  p('tv', 'tv-unitesi', 1.7, 0.45, 1.25, [['oak'], ['oak'], ['modern']]),
  p('bookcase', 'kitaplik', 1.2, 0.35, 1.9, [['oak'], ['oak'], ['modern']]),
  p('shelf', 'kitaplik', 0.8, 0.3, 1.8),
  p('lamp', 'lambader', 0.35, 0.35, 1.6, [['metal'], ['black'], ['modern']]),
  p('bed', 'yatak', 1.6, 2.0, 0.5, [['fabric'], ['grey'], ['modern']]),
  p('night', 'komodin', 0.5, 0.4, 0.55, [['oak'], ['oak'], ['modern']]),
  p('wardrobe', 'gardirop', 1.4, 0.6, 2.0),
  p('table', 'yemek-masasi', 1.7, 0.9, 0.75, [['oak'], ['oak'], ['modern']]),
  p('chair', 'sandalye', 0.45, 0.5, 0.9, [['oak'], ['oak'], ['modern']]),
  p('desk', 'calisma-masasi', 1.3, 0.65, 0.75, [['oak'], ['oak'], ['modern']]),
  p('wchair', 'calisma-koltugu', 0.58, 0.58, 0.95),
];

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const door = (id: string, wallIndex: number, offset: number, width = 0.9): RoomOpening =>
  ({ id, type: 'DOOR', wallIndex, offset, width, sillHeight: 0, height: 2.05, swing: 'INWARD_LEFT' });
const win = (id: string, wallIndex: number, offset: number, width = 1.2): RoomOpening =>
  ({ id, type: 'WINDOW', wallIndex, offset, width, sillHeight: 0.9, height: 1.2, swing: 'NONE' });
const zone = (id: string, roomType: RoomZone['roomType'], polygon: Vec2[]): RoomZone => ({ id, name: id, roomType, polygon, source: 'USER' });
function room(floorPolygon: Vec2[], openings: RoomOpening[], zones: RoomZone[] = []): RoomDocument {
  return { schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7, floorPolygon, openings, zones,
    capturedObjects: [], raisedAreas: [], ceilingAreas: [] };
}

export type FocalKind = 'fireplace' | 'window' | 'art' | 'tv' | 'view';
/** A focal object the scene author marked. A point focal is fixed in the room; an item focal moves with its item. */
export interface Focal { readonly id: string; readonly kind: FocalKind; readonly primary: boolean; readonly point?: readonly [number, number]; readonly itemId?: string }
export interface SymmetryPair { readonly pair: readonly [string, string]; readonly axis: { readonly itemId: string } | { readonly x: number } | { readonly z: number } }
export interface RhythmSet { readonly itemIds: readonly string[]; readonly axis: 'x' | 'z' }
export interface InventoryLine { readonly itemId: string; readonly productId: string }
export interface SeedRecipe { readonly id: string; readonly relations: readonly Record<string, unknown>[] }

export interface ScenarioFacts {
  readonly id: string;
  readonly shape: string;
  readonly room: RoomDocument;
  readonly inventory: readonly InventoryLine[];
  /** Roles the author gives items: seats, desks, table-sets. The oracle does not infer them from slugs. */
  readonly seatIds: readonly string[];
  readonly deskIds: readonly string[];
  readonly focals: readonly Focal[];
  readonly focalPolicy: 'single' | 'multiple' | 'ambiguous';
  readonly symmetryIntent: 'implied' | 'none';
  readonly symmetryPairs: readonly SymmetryPair[];
  readonly rhythmSets: readonly RhythmSet[];
  readonly seedRecipes: readonly SeedRecipe[];
}
const inv = (...entries: [string, string][]): InventoryLine[] => entries.map(([itemId, productId]) => ({ itemId, productId }));
const R = (item: string, extra: Record<string, unknown> = {}) => ({ item, ...extra });

export const SCENARIOS_V2: readonly ScenarioFacts[] = [
  { id: 't-shaped-living', shape: 'T', room: room([[0, 0], [7, 0], [7, 2.6], [4.6, 2.6], [4.6, 5.4], [2.4, 5.4], [2.4, 2.6], [0, 2.6]], [door('door', 4, 0.65), win('window', 0, 2.9, 1.4)]),
    inventory: inv(['sofa', 'sofa3'], ['arm-a', 'arm'], ['coffee', 'coffee'], ['rug', 'rug'], ['tv', 'tv'], ['lamp-a', 'lamp'], ['lamp-b', 'lamp']),
    seatIds: ['sofa', 'arm-a'], deskIds: [], focals: [{ id: 'tv', kind: 'tv', primary: true, itemId: 'tv' }, { id: 'window', kind: 'window', primary: false, point: [3.6, 0] }],
    focalPolicy: 'ambiguous', symmetryIntent: 'none', symmetryPairs: [], rhythmSets: [],
    seedRecipes: [{ id: 'default', relations: [] }, { id: 'tv-north', relations: [R('tv', { against: { wallIndex: 0 } }), R('sofa', { facing: 'tv' })] }] },
  { id: 'u-shaped-open-plan', shape: 'U', room: room([[0, 0], [2.6, 0], [2.6, 3.4], [5.4, 3.4], [5.4, 0], [8, 0], [8, 5.6], [0, 5.6]], [door('door', 6, 0.5), win('window', 5, 2, 1.4)]),
    inventory: inv(['table', 'table'], ['chair-1', 'chair'], ['chair-2', 'chair'], ['chair-3', 'chair'], ['chair-4', 'chair'], ['sofa', 'sofa-compact'], ['tv', 'tv'], ['coffee', 'coffee-small']),
    seatIds: ['sofa'], deskIds: [], focals: [{ id: 'tv', kind: 'tv', primary: true, itemId: 'tv' }], focalPolicy: 'single', symmetryIntent: 'none', symmetryPairs: [],
    rhythmSets: [],
    seedRecipes: [{ id: 'default', relations: [] }, { id: 'sofa-south', relations: [R('sofa', { against: { wallIndex: 6 } }), R('tv', { against: { wallIndex: 0 } })] }] },
  { id: 'trapezoid-bedroom', shape: 'trapezoid', room: room([[0, 0], [5, 0], [5, 4.2], [1.2, 4.2]], [door('door', 1, 0.4), win('window', 0, 1.8, 1.4)]),
    inventory: inv(['bed', 'bed'], ['night-a', 'night'], ['night-b', 'night'], ['wardrobe', 'wardrobe'], ['lamp', 'lamp']),
    seatIds: [], deskIds: [], focals: [{ id: 'window', kind: 'window', primary: true, point: [2.5, 0] }], focalPolicy: 'single', symmetryIntent: 'implied',
    symmetryPairs: [{ pair: ['night-a', 'night-b'], axis: { itemId: 'bed' } }], rhythmSets: [],
    seedRecipes: [{ id: 'default', relations: [] }, { id: 'bed-east', relations: [R('bed', { against: { wallIndex: 1 } })] }] },
  { id: 'galley-living-dining', shape: 'galley', room: room(rect(9.6, 3.3), [door('door-west', 3, 1, 0.9), door('door-east', 1, 1, 0.9), win('window', 2, 4.4, 1.6)]),
    inventory: inv(['table', 'table'], ['chair-1', 'chair'], ['chair-2', 'chair'], ['chair-3', 'chair'], ['chair-4', 'chair'], ['sofa', 'sofa-compact'], ['tv', 'tv'], ['shelf-1', 'shelf'], ['shelf-2', 'shelf']),
    seatIds: ['sofa'], deskIds: [], focals: [{ id: 'tv', kind: 'tv', primary: true, itemId: 'tv' }], focalPolicy: 'single', symmetryIntent: 'none', symmetryPairs: [],
    rhythmSets: [{ itemIds: ['shelf-1', 'shelf-2'], axis: 'x' }],
    seedRecipes: [{ id: 'default', relations: [] }, { id: 'tv-east', relations: [R('tv', { against: { wallIndex: 1 } }), R('sofa', { facing: 'tv' })] }] },
  { id: 'two-doors-window-wall', shape: 'rectangle-two-doors', room: room(rect(6, 4.6), [door('door-a', 0, 0.4), door('door-b', 1, 3.3), win('win-1', 2, 0.9, 1.4), win('win-2', 2, 3.6, 1.4)]),
    inventory: inv(['sofa', 'sofa3'], ['arm-a', 'arm'], ['coffee', 'coffee'], ['rug', 'rug'], ['tv', 'tv'], ['bookcase', 'bookcase'], ['lamp-a', 'lamp'], ['lamp-b', 'lamp']),
    seatIds: ['sofa', 'arm-a'], deskIds: [], focals: [{ id: 'tv', kind: 'tv', primary: true, itemId: 'tv' }, { id: 'view', kind: 'view', primary: false, point: [3, 4.6] }],
    focalPolicy: 'ambiguous', symmetryIntent: 'none', symmetryPairs: [], rhythmSets: [],
    seedRecipes: [{ id: 'default', relations: [] }, { id: 'tv-west', relations: [R('tv', { against: { wallIndex: 3 } }), R('sofa', { facing: 'tv' })] }] },
  { id: 'open-living-dining-work', shape: 'open-plan', room: room(rect(8, 5.4), [door('door', 0, 0.5), win('window-n', 0, 5.5, 1.6), win('window-s', 2, 3.5, 2.0)],
      [zone('living', 'LIVING', [[0.3, 2.2], [3.8, 2.2], [3.8, 5.1], [0.3, 5.1]]), zone('dining', 'DINING', [[4.2, 0.4], [7.7, 0.4], [7.7, 2.8], [4.2, 2.8]]), zone('study', 'STUDY', [[4.6, 3.4], [7.7, 3.4], [7.7, 5.1], [4.6, 5.1]])]),
    inventory: inv(['sofa', 'sofa3'], ['arm', 'arm'], ['coffee', 'coffee'], ['tv', 'tv'], ['table', 'table'], ['chair-1', 'chair'], ['chair-2', 'chair'], ['chair-3', 'chair'], ['chair-4', 'chair'], ['desk', 'desk'], ['wchair', 'wchair'], ['shelf', 'shelf']),
    seatIds: ['sofa', 'arm'], deskIds: ['desk'], focals: [{ id: 'tv', kind: 'tv', primary: true, itemId: 'tv' }, { id: 'window-s', kind: 'window', primary: false, point: [4.5, 5.4] }],
    focalPolicy: 'ambiguous', symmetryIntent: 'none', symmetryPairs: [], rhythmSets: [],
    seedRecipes: [{ id: 'default', relations: [] }, { id: 'zoned', relations: [R('sofa', { zone: 'living' }), R('table', { zone: 'dining' }), R('desk', { zone: 'study' })] }] },
  { id: 'compact-studio', shape: 'square-compact', room: room(rect(4.2, 4.2), [door('door', 0, 0.4), win('window', 2, 1.5, 1.4)]),
    inventory: inv(['sofa', 'sofa-compact'], ['desk', 'desk'], ['wchair', 'wchair'], ['shelf', 'shelf'], ['tv', 'tv'], ['lamp', 'lamp']),
    seatIds: ['sofa'], deskIds: ['desk'], focals: [{ id: 'tv', kind: 'tv', primary: true, itemId: 'tv' }, { id: 'window', kind: 'window', primary: false, point: [2.2, 4.2] }],
    focalPolicy: 'ambiguous', symmetryIntent: 'none', symmetryPairs: [], rhythmSets: [], seedRecipes: [{ id: 'default', relations: [] }, { id: 'desk-window', relations: [R('desk', { against: { wallIndex: 2 } })] }] },
  { id: 'chamfered-living', shape: 'chamfered', room: room([[0, 0], [6.2, 0], [6.2, 3.4], [5, 4.6], [0, 4.6]], [door('door', 4, 0.5), win('window', 0, 2.4, 1.6)]),
    inventory: inv(['sofa', 'sofa3'], ['arm', 'arm'], ['coffee', 'coffee'], ['rug', 'rug'], ['tv', 'tv'], ['lamp-a', 'lamp'], ['lamp-b', 'lamp']),
    seatIds: ['sofa', 'arm'], deskIds: [], focals: [{ id: 'art', kind: 'art', primary: true, point: [0, 2.3] }, { id: 'tv', kind: 'tv', primary: false, itemId: 'tv' }],
    focalPolicy: 'multiple', symmetryIntent: 'none', symmetryPairs: [], rhythmSets: [],
    seedRecipes: [{ id: 'default', relations: [] }, { id: 'tv-east', relations: [R('tv', { against: { wallIndex: 1 } }), R('sofa', { facing: 'tv' })] }] },
  { id: 'l-shaped-bedroom-study', shape: 'L-bedroom', room: room([[0, 0], [5.4, 0], [5.4, 2.2], [3.4, 2.2], [3.4, 4.8], [0, 4.8]], [door('door', 4, 0.5), win('window', 1, 0.5, 1.2)]),
    inventory: inv(['bed', 'bed'], ['night-a', 'night'], ['night-b', 'night'], ['desk', 'desk'], ['wchair', 'wchair'], ['wardrobe', 'wardrobe']),
    seatIds: [], deskIds: ['desk'], focals: [{ id: 'window', kind: 'window', primary: true, point: [5.4, 1.1] }], focalPolicy: 'single', symmetryIntent: 'implied',
    symmetryPairs: [{ pair: ['night-a', 'night-b'], axis: { itemId: 'bed' } }], rhythmSets: [],
    seedRecipes: [{ id: 'default', relations: [] }, { id: 'desk-window', relations: [R('desk', { against: { wallIndex: 1 } })] }] },
  { id: 'wide-shallow-media-wall', shape: 'wide-shallow', room: room(rect(7.8, 4.2), [door('door', 3, 0.5), win('window', 2, 3, 2)]),
    inventory: inv(['sofa', 'sofa3'], ['arm-a', 'arm'], ['arm-b', 'arm'], ['coffee', 'coffee'], ['tv', 'tv'], ['shelf-1', 'shelf'], ['shelf-2', 'shelf'], ['shelf-3', 'shelf'], ['lamp-a', 'lamp'], ['lamp-b', 'lamp']),
    seatIds: ['sofa', 'arm-a', 'arm-b'], deskIds: [], focals: [{ id: 'fireplace', kind: 'fireplace', primary: true, point: [5.6, 0] }, { id: 'tv', kind: 'tv', primary: false, itemId: 'tv' }, { id: 'window', kind: 'window', primary: false, point: [3.7, 3.6] }],
    focalPolicy: 'multiple', symmetryIntent: 'implied', symmetryPairs: [{ pair: ['arm-a', 'arm-b'], axis: { itemId: 'sofa' } }, { pair: ['lamp-a', 'lamp-b'], axis: { itemId: 'sofa' } }],
    rhythmSets: [{ itemIds: ['shelf-1', 'shelf-2', 'shelf-3'], axis: 'x' }],
    seedRecipes: [{ id: 'default', relations: [] }, { id: 'tv-west', relations: [R('tv', { against: { wallIndex: 3 } }), R('sofa', { facing: 'tv' })] }] },
  { id: 'narrow-bedroom', shape: 'narrow', room: room(rect(3, 5), [door('door', 0, 0.3), win('window', 2, 0.9, 1.2)]),
    inventory: inv(['bed', 'bed'], ['night-a', 'night'], ['night-b', 'night'], ['wardrobe', 'wardrobe'], ['desk', 'desk'], ['wchair', 'wchair']),
    seatIds: [], deskIds: ['desk'], focals: [{ id: 'window', kind: 'window', primary: true, point: [1.5, 5] }], focalPolicy: 'single', symmetryIntent: 'implied',
    symmetryPairs: [{ pair: ['night-a', 'night-b'], axis: { itemId: 'bed' } }], rhythmSets: [],
    seedRecipes: [{ id: 'default', relations: [] }, { id: 'bed-south', relations: [R('bed', { against: { wallIndex: 2 } })] }] },
];
