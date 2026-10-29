import { type FamilyMember, type ProductCardFamily, type ProductFamilyDetail } from './family';

/** Test fixtures for CV2-05v-3: one family with a colour, a material, a size, a photo-chip and a floor-mount member. */
export const member = (
  over: Partial<FamilyMember> & Pick<FamilyMember, 'productId' | 'slug' | 'label'>,
): FamilyMember => ({
  axis: 'COLOUR',
  chip: 'colour',
  colourHex: '#8e8e8e',
  thumbnailUrl: `https://img.test/${over.slug}.jpg`,
  matches: true,
  has3d: true,
  selected: false,
  available: true,
  price: 58900,
  currency: 'TRY',
  width: 1.68,
  depth: 0.88,
  height: 0.84,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR'],
  ...over,
});

export const FAMILY_MEMBERS: FamilyMember[] = [
  member({ productId: 'm-gri', slug: 'sofa-gri', label: 'Gri', selected: true }),
  member({ productId: 'm-bej', slug: 'sofa-bej', label: 'Bej', colourHex: '#d8c8a8' }),
  member({
    productId: 'm-deri',
    slug: 'sofa-deri',
    label: 'Deri',
    axis: 'MATERIAL',
    chip: 'text',
    colourHex: null,
    price: 64900,
  }),
  member({
    productId: 'm-buyuk',
    slug: 'sofa-buyuk',
    label: '460 cm',
    axis: 'SIZE',
    chip: 'text',
    colourHex: null,
    width: 4.6,
    price: 99900,
  }),
  member({
    productId: 'm-foto',
    slug: 'sofa-foto',
    label: 'Seçenek 5',
    axis: 'OTHER',
    chip: 'photo',
    colourHex: null,
    price: 61900,
  }),
];

export const FAMILY: ProductFamilyDetail = {
  id: 'fam-1',
  axis: 'COLOUR_MATERIAL_SIZE',
  members: FAMILY_MEMBERS,
};

export const cardFamily = (over: Partial<ProductCardFamily> = {}): ProductCardFamily => ({
  id: 'fam-1',
  memberCount: 5,
  axis: 'COLOUR_MATERIAL_SIZE',
  priceMin: 58900,
  priceMax: 99900,
  swatches: FAMILY_MEMBERS.map(
    ({ productId, slug, label, axis, colourHex, chip, thumbnailUrl, matches, has3d }) => ({
      productId,
      slug,
      label,
      axis,
      colourHex,
      chip,
      thumbnailUrl,
      matches,
      has3d,
    }),
  ),
  ...over,
});
