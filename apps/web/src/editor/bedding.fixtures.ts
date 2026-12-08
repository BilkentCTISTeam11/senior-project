import type { PlacedItem } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import { cushionProduct, guestOf, guestRoom, guestScene, placed, sofaProduct, tableProduct, vaseProduct } from './guests.fixtures';
import { cacheFamilyMembers, clearFamilyMembers } from './beddingFit';
import { useEditorStore } from './editor.store';

/** Task 66-D fixtures: undressed beds in the six CV2-24 widths, the four bedding families and their size members. */
export { cushionProduct, guestRoom, guestScene, guestOf, placed, sofaProduct, tableProduct, vaseProduct };

export const WIDTHS = [90, 100, 120, 140, 160, 180] as const;
export const BEDDING_LEAVES = ['yorgan-nevresim', 'yatak-ortusu', 'yastik', 'battaniye'];

const base = (patch: Partial<EditorProduct>): EditorProduct => ({
  displayOnly: false,
  id: 'p', slug: 'p', name: 'P', width: 1, depth: 1, height: 0.8, price: 100, currency: 'TRY', anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR'], carriesItems: false, fixtureType: 'NONE', thumbnailUrl: null, available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [], assetVersions: [],
  asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: '/a.glb' }, currentValidatedAsset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: '/a.glb' }, ...patch,
});

/** An undressed bed: bbox width W + 4 cm (headboard included), depth 2.05, soft host for the four leaves at 0.45 of the height. */
export const bedOf = (widthCm: number, patch: Partial<EditorProduct> = {}): EditorProduct =>
  base({
    id: `bed-${widthCm}`, slug: `bed-${widthCm}`, name: `Yatak ${widthCm}`, width: widthCm / 100 + 0.04, depth: 2.05, height: 1.1,
    categorySlug: 'yatak', softHostGuests: [...BEDDING_LEAVES], softHostSeatFraction: 0.45,
    familyId: 'bed-fam', familyAxis: 'SIZE', familyMemberCount: 6, ...patch,
  });
export const beds = WIDTHS.map((w) => bedOf(w));
export const bedProduct = (widthCm: number) => beds.find((b) => b.id === `bed-${widthCm}`)!;

const surface = (patch: Partial<EditorProduct>) => base({ anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'], price: 50, ...patch });
const familyOf = (key: string, category: string, name: string, size: (w: number) => Pick<EditorProduct, 'width' | 'depth' | 'height'>) =>
  WIDTHS.map((w) =>
    surface({ id: `${key}-${w}`, slug: `${key}-${w}`, name: `${name} ${w}`, categorySlug: category, familyId: `${key}-fam`, familyAxis: 'SIZE', familyMemberCount: WIDTHS.length, ...size(w) }),
  );
export const duvets = familyOf('duvet', 'yorgan-nevresim', 'Yorgan', (w) => ({ width: w / 100 + 0.025, depth: 1.32, height: 0.05 }));
export const greyDuvets = familyOf('grey', 'yorgan-nevresim', 'Gri yorgan', (w) => ({ width: w / 100 + 0.025, depth: 1.32, height: 0.05 }));
export const spreads = familyOf('spread', 'yatak-ortusu', 'Örtü', (w) => ({ width: w / 100 + 0.025, depth: 1.9, height: 0.012 }));
export const duvetOf = (w: number) => duvets.find((d) => d.id === `duvet-${w}`)!;
export const spreadOf = (w: number) => spreads.find((d) => d.id === `spread-${w}`)!;
export const greyOf = (w: number) => greyDuvets.find((d) => d.id === `grey-${w}`)!;

const pillowFamily = { familyId: 'pillow-fam', familyAxis: 'SIZE' as const, familyMemberCount: 2, categorySlug: 'yastik' };
export const pillow1 = surface({ id: 'pillow-1', slug: 'pillow-1', name: '1 adet', width: 0.7, depth: 0.5, height: 0.13, ...pillowFamily });
export const pillow2 = surface({ id: 'pillow-2', slug: 'pillow-2', name: "2'li", width: 1.42, depth: 0.5, height: 0.13, ...pillowFamily });
const blueFamily = { familyId: 'blue-fam', familyAxis: 'SIZE' as const, familyMemberCount: 2, categorySlug: 'yastik' };
export const blue1 = surface({ id: 'blue-1', slug: 'blue-1', name: 'Mavi 1 adet', width: 0.7, depth: 0.5, height: 0.13, ...blueFamily });
export const blue2 = surface({ id: 'blue-2', slug: 'blue-2', name: "Mavi 2'li", width: 1.42, depth: 0.5, height: 0.13, ...blueFamily });
const throwFamily = { familyId: 'throw-fam', familyAxis: 'SIZE' as const, familyMemberCount: 2, categorySlug: 'battaniye' };
export const throwBig = surface({ id: 'throw-big', slug: 'throw-big', name: 'Büyük', width: 1.3, depth: 0.57, height: 0.04, ...throwFamily });
export const throwSmall = surface({ id: 'throw-small', slug: 'throw-small', name: 'Küçük', width: 0.65, depth: 0.45, height: 0.05, ...throwFamily });

/** A kid's cot (also a soft host for bedding) and a desk that carries items but takes no bedding. */
export const cotProduct = base({
  id: 'cot', slug: 'cot', name: 'Karyola', width: 0.8, depth: 1.5, height: 0.9, categorySlug: 'cocuk-karyolasi',
  softHostGuests: [...BEDDING_LEAVES], softHostSeatFraction: 0.45,
});
export const deskProduct = { ...tableProduct, id: 'desk', slug: 'desk', name: 'Masa', categorySlug: 'calisma-masasi' };

export const allBeddingProducts: EditorProduct[] = [
  ...beds, ...duvets, ...greyDuvets, ...spreads, pillow1, pillow2, blue1, blue2, throwBig, throwSmall, cotProduct, deskProduct, vaseProduct, sofaProduct, cushionProduct,
];

/** The families the prefetch would cache (members of each size family). */
export const FAMILIES: Record<string, EditorProduct[]> = {
  'duvet-fam': duvets, 'grey-fam': greyDuvets, 'spread-fam': spreads, 'pillow-fam': [pillow1, pillow2], 'blue-fam': [blue1, blue2], 'throw-fam': [throwBig, throwSmall],
};
export const cacheFamilies = (only: string[] = Object.keys(FAMILIES)) => {
  clearFamilyMembers();
  for (const id of only) cacheFamilyMembers(id, FAMILIES[id]!);
};

export const state = () => useEditorStore.getState();
/** Loads a scene with every bedding product in the cache (and, by default, every family cached). */
export const loadBedding = (items: PlacedItem[], families: string[] | false = Object.keys(FAMILIES)) => {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, scene: guestScene(items), products: allBeddingProducts });
  useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT' });
  if (families) cacheFamilies(families); else clearFamilyMembers();
};
/** A bed placed at (3, 3) facing +Z (foot towards +Z). */
export const bedItem = (widthCm: number, patch: Partial<PlacedItem> = {}) => placed('bed', `bed-${widthCm}`, { position: { x: 3, y: 0, z: 3 }, ...patch });
export const SEAT_Y = 1.1 * 0.45;
