import { act } from '@testing-library/react-native';
import i18n from '../../i18n';
import type { FamilyMember, ProductCardFamily, ProductFamilyDetail } from '../../catalog/family';

/** CV2-05v-4 fixtures: one family with colour, material, size, photo-chip (with a mount phrase) and unavailable members. */
export const member = (over: Partial<FamilyMember> & Pick<FamilyMember, 'productId' | 'slug' | 'label'>): FamilyMember => ({
  axis: 'COLOUR', chip: 'colour', colourHex: '#8e8e8e', thumbnailUrl: `https://img.test/${over.slug}.jpg`, matches: true, has3d: true,
  selected: false, available: true, price: 58900, currency: 'TRY', width: 1.68, depth: 0.88, height: 0.84, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'],
  ...over,
});

export const FAMILY_MEMBERS: FamilyMember[] = [
  member({ productId: 'm-gri', slug: 'sofa-gri', label: 'Gri', selected: true }),
  member({ productId: 'm-bej', slug: 'sofa-bej', label: 'Bej', colourHex: '#d8c8a8' }),
  member({ productId: 'm-deri', slug: 'sofa-deri', label: 'Deri', axis: 'MATERIAL', chip: 'text', colourHex: null, price: 64900 }),
  member({ productId: 'm-buyuk', slug: 'sofa-buyuk', label: '460 cm', axis: 'SIZE', chip: 'text', colourHex: null, width: 4.6, price: 99900 }),
  member({ productId: 'm-foto', slug: 'sofa-foto', label: 'Seçenek 5 · duvara monte', axis: 'OTHER', chip: 'photo', colourHex: null, price: 61900 }),
];

export const FAMILY: ProductFamilyDetail = { id: 'fam-1', axis: 'COLOUR_MATERIAL_SIZE', members: FAMILY_MEMBERS };

export const swatchOf = ({ productId, slug, label, axis, colourHex, chip, thumbnailUrl, matches, has3d }: FamilyMember) =>
  ({ productId, slug, label, axis, colourHex, chip, thumbnailUrl, matches, has3d });

export const cardFamily = (over: Partial<ProductCardFamily> = {}): ProductCardFamily => ({
  id: 'fam-1', memberCount: 5, axis: 'COLOUR_MATERIAL_SIZE', priceMin: 58900, priceMax: 99900, swatches: FAMILY_MEMBERS.map(swatchOf), ...over,
});

/** Switches the app language inside `act`, so mounted components that re-render on it raise no act warning. */
export const setLanguage = async (language: string) => {
  await act(async () => { await i18n.changeLanguage(language); });
};
