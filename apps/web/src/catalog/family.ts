import { type components } from '../../../../packages/api-client/src/schema';

/**
 * CV2-05v-3: the customer-facing shape of a product family (colour / material / size siblings).
 * The types are the API's own (regenerated api-client); this module holds only the pure rules the web shares
 * between the product page, the cards and the editor.
 */
export type FamilyAxis = components['schemas']['FamilyAxis'];
export type FamilyChip = components['schemas']['FamilySwatchResponse']['chip'];
export type FamilySwatch = components['schemas']['FamilySwatchResponse'];
export type ProductCardFamily = components['schemas']['ProductCardFamilyResponse'];
export type FamilyMember = components['schemas']['FamilyMemberResponse'];
export type ProductFamilyDetail = components['schemas']['ProductFamilyDetailResponse'];

/**
 * The axes that make a family member a picker option. An ALLOW-LIST on purpose (spec F5/B1): a future `MOUNT` member
 * (CV2-12g) or any axis this build does not know is never offered, and `axis !== 'MOUNT'` would not even compile
 * against today's generated union.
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

export const isPickerMember = (axis: string | null | undefined): boolean =>
  axis != null && PICKER_AXES.has(axis);

export interface FamilyAxisFlags {
  colour: boolean;
  material: boolean;
  size: boolean;
}

export function familyAxisFlags(axis: string | null | undefined): FamilyAxisFlags {
  const a = axis ?? '';
  return {
    colour: a.includes('COLOUR'),
    material: a.includes('MATERIAL'),
    size: a.includes('SIZE'),
  };
}

/** i18n keys of the group heading, in the fixed order colour, material, size; `options` when no flag is set. */
export function familyHeadingKeys(axis: string | null | undefined): string[] {
  const flags = familyAxisFlags(axis);
  const keys: string[] = [];
  if (flags.colour) keys.push('catalog.family.colour');
  if (flags.material) keys.push('catalog.family.material');
  if (flags.size) keys.push('catalog.family.size');
  return keys.length > 0 ? keys : ['catalog.family.options'];
}

/**
 * CV2-04g S4: the option picker (and the card swatches) are hidden when the API says the size is chosen in the editor only
 * (`pickerScope === 'EDITOR'`). A missing value (an older API) keeps today's picker.
 */
export const familyPickerHidden = (
  family: { pickerScope?: string | null } | null | undefined,
): boolean => family?.pickerScope === 'EDITOR';

/** Members that may appear in a picker: allow-listed axis only, in the API's order (sort order, then id). */
export const pickerMembers = <T extends { axis: string }>(members: readonly T[]): T[] =>
  members.filter((member) => isPickerMember(member.axis));

/** A family is only worth a picker with at least two options (the API already enforces it; this is the client backstop). */
export const familyIsEffective = (
  family: { members: readonly { axis: string }[] } | null | undefined,
): boolean => Boolean(family) && pickerMembers(family!.members).length >= 2;

/** Price difference of an option against the selected one; null when equal (nothing is shown then). */
export function priceDelta(price: number, selectedPrice: number): number | null {
  const delta = Math.round(price) - Math.round(selectedPrice);
  return delta === 0 ? null : delta;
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
