import { type components } from '../../../../packages/api-client/src/schema';
import { familyAxisFlags } from '../catalog/family';

/**
 * CV2-05v-3c: the admin view of a product family and the pure rules of its edit form. The shapes are the API's own
 * (regenerated api-client); the checks mirror the server's label rules (`isAcceptableFamilyLabel`) so the form can say what is wrong
 * before the request, while the server stays the authority (it answers 400 `FAMILY_LABEL_INVALID` for anything this lets through).
 */
export type AdminFamily = components['schemas']['AdminFamilyResponse'];
export type AdminFamilyMember = components['schemas']['AdminFamilyMemberResponse'];
export type FamilyMemberPatch = components['schemas']['UpdateFamilyMemberDto'];
export type AdminFamilyAxis = AdminFamilyMember['axis'];

/** The eight axes an admin can pick (the picker allow-list; `MOUNT` is not offered and the API refuses it). */
export const ADMIN_FAMILY_AXES: readonly AdminFamilyAxis[] = [
  'COLOUR',
  'MATERIAL',
  'SIZE',
  'COLOUR_MATERIAL',
  'COLOUR_SIZE',
  'MATERIAL_SIZE',
  'COLOUR_MATERIAL_SIZE',
  'OTHER',
];

export const FAMILY_LABEL_MAX = 40;
const HEX = /^#[0-9a-f]{6}$/;

/** True when the axis carries a swatch colour (the database CHECK `product_family_members_colour_axis`). */
export const axisAllowsColour = (axis: string): boolean => familyAxisFlags(axis).colour;

/** The label as the server stores it: surrounding spaces removed, NFC. */
export const cleanLabel = (label: string): string => label.replace(/^ +| +$/g, '').normalize('NFC');

export type LabelProblem = 'required' | 'length' | 'characters';

/** What is wrong with a label before it is sent, or null. Length counts code points like the server. */
export function labelProblem(raw: string): LabelProblem | null {
  const label = cleanLabel(raw);
  if (label.length === 0) return 'required';
  if ([...label].length > FAMILY_LABEL_MAX) return 'length';
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label) || /[^\P{Zs} ]/u.test(label)) return 'characters';
  return null;
}

/** Lowercase `#rrggbb` from what a person typed (`#ABC123`, `abc123`), or null when it is not a six digit hex colour. */
export function normaliseHex(raw: string): string | null {
  const text = raw.trim().toLowerCase();
  const value = text.startsWith('#') ? text : `#${text}`;
  return HEX.test(value) ? value : null;
}

/**
 * The product name is a creation-time snapshot ("Koltuk, Gri"); a label edit never renames it. A name of that shape whose tail is not the
 * member's label is flagged ("Ad ve etiket farklı"); a name without a ", " (an anchor's own name) is not.
 */
export function nameDiverges(name: string, label: string): boolean {
  const at = name.lastIndexOf(', ');
  if (at < 0) return false;
  return !sameLabel(name.slice(at + 2).trim(), label);
}

/** Equal under the Turkish or the default case fold (the server's rule: "KOYU GRI", "KOYU GRİ" and "Koyu Gri" are one label). */
export const sameLabel = (a: string, b: string): boolean =>
  a.toLocaleLowerCase('tr-TR') === b.toLocaleLowerCase('tr-TR') || a.toLowerCase() === b.toLowerCase();

/** The form's draft of one member. */
export interface MemberDraft {
  label: string;
  axis: AdminFamilyAxis;
  /** The text of the colour field ('' = no swatch colour). */
  colour: string;
  sortOrder: string;
  isDefault: boolean;
}

export const draftOf = (member: AdminFamilyMember): MemberDraft => ({
  label: member.label,
  axis: member.axis,
  colour: member.colourHex ?? '',
  sortOrder: String(member.sortOrder),
  isDefault: member.isDefault,
});

export interface DraftCheck {
  label: LabelProblem | null;
  colour: 'format' | null;
  sortOrder: 'range' | null;
  /** The member's swatch colour is dropped by this edit because the chosen axis carries none. */
  dropsColour: boolean;
  valid: boolean;
  /** Only the fields that differ from the stored member, in the PATCH body's shape; null when nothing changed or the draft is invalid. */
  patch: FamilyMemberPatch | null;
  changed: boolean;
}

/** Validates a draft against its member and builds the minimal PATCH body. */
export function checkDraft(member: AdminFamilyMember, draft: MemberDraft): DraftCheck {
  const label = labelProblem(draft.label);
  const carriesColour = axisAllowsColour(draft.axis);
  const typedColour = draft.colour.trim();
  const colour = carriesColour && typedColour !== '' && normaliseHex(typedColour) === null ? 'format' : null;
  const order = Number(draft.sortOrder);
  const sortOrder = draft.sortOrder.trim() === '' || !Number.isInteger(order) || order < 0 || order > 1000 ? 'range' : null;
  const nextColour = !carriesColour || typedColour === '' ? null : normaliseHex(typedColour);
  const dropsColour = !carriesColour && member.colourHex !== null;
  const patch: FamilyMemberPatch = {};
  if (label === null && cleanLabel(draft.label) !== member.label) patch.label = cleanLabel(draft.label);
  if (draft.axis !== member.axis) patch.axis = draft.axis;
  if (colour === null && nextColour !== member.colourHex) patch.colourHex = nextColour;
  if (sortOrder === null && order !== member.sortOrder) patch.sortOrder = order;
  // The default can only be switched on here (the API refuses unsetting it; another member must be made the default).
  if (draft.isDefault && !member.isDefault) patch.isDefault = true;
  const changed = Object.keys(patch).length > 0;
  const valid = label === null && colour === null && sortOrder === null;
  return { label, colour, sortOrder, dropsColour, valid, changed, patch: valid && changed ? patch : null };
}

/** The hex to show in the colour picker: the draft's colour when valid, else a neutral grey (the picker needs a value). */
export const pickerHex = (draft: MemberDraft): string => normaliseHex(draft.colour) ?? '#888888';
