import type { ProductCard, ProductDetail } from '@keyif/api-client';

/**
 * CV2-05v-4: the customer-facing shape of a product family (colour / material / size siblings) on mobile.
 *
 * The types come from the generated API client. The pure rules below mirror `apps/web/src/catalog/family.ts`
 * (the web has no shared package for them yet): the picker allow-list, the group heading keys, the price delta and
 * the Turkish ablative suffix. Keep the two files in step: `familyDrift.test.ts` imports the web file and fails when the shared
 * rules diverge (every axis, 0-120 and round numbers up to 1e9). The web header names this file as its mirror.
 */
export type ProductCardFamily = NonNullable<ProductCard['family']>;
export type FamilySwatch = ProductCardFamily['swatches'][number];
export type FamilyAxis = FamilySwatch['axis'];
export type FamilyChip = FamilySwatch['chip'];
export type ProductFamilyDetail = NonNullable<ProductDetail['family']>;
export type FamilyMember = ProductFamilyDetail['members'][number];

/** Most swatches a card shows; the rest is "+N" (same limit as the web card). */
export const SWATCH_LIMIT = 6;

/**
 * The axes that make a family member a picker option. An ALLOW-LIST on purpose (spec F5/B1): a future `MOUNT`
 * member (CV2-12g) or any axis this build does not know is never offered.
 */
const PICKER_AXES: ReadonlySet<string> = new Set<FamilyAxis>([
  'COLOUR',
  'SIZE',
  'COLOUR_SIZE',
  'MATERIAL',
  'COLOUR_MATERIAL',
  'MATERIAL_SIZE',
  'COLOUR_MATERIAL_SIZE',
  'OTHER',
]);

export const isPickerMember = (axis: string | null | undefined): boolean => axis != null && PICKER_AXES.has(axis);

export function familyAxisFlags(axis: string | null | undefined) {
  const a = axis ?? '';
  return { colour: a.includes('COLOUR'), material: a.includes('MATERIAL'), size: a.includes('SIZE') };
}

/** i18n keys of the group heading, in the fixed order colour, material, size; `options` when no flag is set. */
/**
 * CV2-04g S4 (mirror of `familyPickerHidden` in `apps/web/src/catalog/family.ts`): the picker and the card swatches are hidden
 * when the API says the size is chosen in the editor only. A missing `pickerScope` (an older API) keeps the picker.
 */
export const familyPickerHidden = (family: { pickerScope?: string | null } | null | undefined): boolean =>
  family?.pickerScope === 'EDITOR';

export function familyHeadingKeys(axis: string | null | undefined): string[] {
  const flags = familyAxisFlags(axis);
  const keys: string[] = [];
  if (flags.colour) keys.push('catalog.family.colour');
  if (flags.material) keys.push('catalog.family.material');
  if (flags.size) keys.push('catalog.family.size');
  return keys.length > 0 ? keys : ['catalog.family.options'];
}

/** Members that may appear in a picker: allow-listed axis only, in the API's order (sort order, then id). */
export const pickerMembers = <T extends { axis: string }>(members: readonly T[]): T[] =>
  members.filter((member) => isPickerMember(member.axis));

/** A family is only worth a picker with at least two options (the API already enforces it; this is the client backstop). */
export const familyIsEffective = (family: { members: readonly { axis: string }[] } | null | undefined): boolean =>
  !!family && pickerMembers(family.members).length >= 2;

/** Price difference of an option against the selected one; null when equal (nothing is shown then). */
export function priceDelta(price: number, selectedPrice: number): number | null {
  const delta = Math.round(price) - Math.round(selectedPrice);
  return delta === 0 ? null : delta;
}

/** A text chip is wider than a dot or thumbnail: it takes two slots. */
const slotsOf = (swatch: FamilySwatch) => (swatch.chip === 'text' ? 2 : 1);

/** The leading swatches that fit `slots`; when not all of the family fits, the last slot is kept for the "+N" count. */
export function swatchesThatFit(all: FamilySwatch[], memberCount: number, slots: number): FamilySwatch[] {
  if (all.length === memberCount && all.reduce((sum, swatch) => sum + slotsOf(swatch), 0) <= slots) return all;
  const fit: FamilySwatch[] = [];
  let used = 0;
  for (const swatch of all) {
    if (used + slotsOf(swatch) > slots - 1) break;
    fit.push(swatch);
    used += slotsOf(swatch);
  }
  // Never a row of only "+N": on a very narrow card the first option is still shown (the row may clip its edge).
  return fit.length === 0 && all.length > 0 ? [all[0]!] : fit;
}

/**
 * The Turkish ablative suffix ("-den/-dan/-ten/-tan") that follows the last SPOKEN word of a whole number, for
 * "₺58.900'den" style price-from labels: 10 "on" takes -dan, 20 "yirmi" -den, 100 "yüz" -den, 1.000 "bin" -den.
 */
export function trAblativeSuffix(amount: number): string {
  const n = Math.abs(Math.round(amount));
  const last = n % 10;
  if (n === 0) return 'dan'; // sıfır
  if (last !== 0) return ['', 'den', 'den', 'ten', 'ten', 'ten', 'dan', 'den', 'den', 'dan'][last]!;
  const tens = Math.floor((n % 100) / 10);
  if (tens !== 0) return ['', 'dan', 'den', 'dan', 'tan', 'den', 'tan', 'ten', 'den', 'dan'][tens]!;
  if (n % 1000 !== 0) return 'den'; // yüz
  if (n % 1_000_000 !== 0) return 'den'; // bin
  return 'dan'; // milyon
}

const TR_WHOLE = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 0 });

/**
 * The card's "from" price text: "₺58.900'den" (Turkish, TRY) or "from ₺58,900" (English / other currencies), or null when
 * the family's prices do not differ. The Turkish form always puts the symbol in front, because the suffix follows the
 * last spoken word of the NUMBER ("58.900 ₺'den" would have to be "₺'dan").
 */
export function familyPriceFrom(
  family: Pick<ProductCardFamily, 'priceMin' | 'priceMax'>,
  currency: string,
  locale: string,
  t: (key: string, options?: Record<string, unknown>) => string,
  formatAmount: (amount: number, currency: string, locale: string) => string,
): string | null {
  if (!(family.priceMin < family.priceMax)) return null;
  if (locale.startsWith('tr') && currency === 'TRY') {
    const number = TR_WHOLE.format(family.priceMin);
    return t('catalog.family.priceFrom', { price: `₺${number}`, suffix: trAblativeSuffix(family.priceMin) });
  }
  return t('catalog.family.priceFromAny', { price: formatAmount(family.priceMin, currency, locale) });
}

/**
 * The card summary of a detail's family (for the recently-viewed list, which stores cards): this product's swatch
 * first, then the others in the API's order, at most `SWATCH_LIMIT`. Null without an effective family.
 */
export function cardFamilyFromDetail(detail: Pick<ProductDetail, 'id' | 'family'>): ProductCardFamily | null {
  const family = detail.family;
  if (!family || !familyIsEffective(family)) return null;
  const members = pickerMembers(family.members);
  const own = members.find((member) => member.productId === detail.id);
  if (!own) return null;
  const prices = members.map((member) => member.price);
  const swatch = ({ productId, slug, label, axis, colourHex, chip, thumbnailUrl, has3d }: FamilyMember): FamilySwatch =>
    ({ productId, slug, label, axis, colourHex, chip, thumbnailUrl, has3d, matches: true });
  return {
    id: family.id,
    memberCount: members.length,
    axis: family.axis,
    ...(family.pickerScope ? { pickerScope: family.pickerScope } : {}),
    priceMin: Math.min(...prices),
    priceMax: Math.max(...prices),
    swatches: [own, ...members.filter((member) => member !== own)].slice(0, SWATCH_LIMIT).map(swatch),
  };
}
