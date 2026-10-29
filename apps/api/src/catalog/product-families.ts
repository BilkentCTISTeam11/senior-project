/**
 * CV2-05v-1 — product families (colour/size siblings as ordinary products grouped by a membership table).
 *
 * Pure constants, types and validators only: no database access, no Prisma client import. The tables, CHECKs and
 * triggers live in migration 20261029110000_product_families; these values mirror them so the importer, the API
 * services (05v-2) and the tests share one definition. The read contract (visibility predicate, collapse SQL,
 * swatch assembly) and the vendor PATCH 409 preflight arrive with 05v-2 in this same module.
 */

/** Mirrors the `FamilyAxis` enum; a local union so this module does not depend on a regenerated Prisma client. */
export const FAMILY_AXES = ['COLOUR', 'SIZE', 'COLOUR_SIZE', 'OTHER'] as const;
export type FamilyAxisName = (typeof FAMILY_AXES)[number];

/** Public option label bound (product_family_members_label_valid). */
export const FAMILY_LABEL_MAX_LENGTH = 40;
/** A family never has more members than this (spec §4.3, §7.4); oversized families fail closed. */
export const FAMILY_MAX_MEMBERS = 40;
/** Lowercase `#rrggbb` only (product_family_members_colour_hex_valid). */
export const FAMILY_COLOUR_HEX_PATTERN = /^#[0-9a-f]{6}$/;

/** Stable database constraint names (SQLSTATE 23514 unless stated) that callers map to HTTP errors in 05v-2. */
export const FAMILY_CONSTRAINTS = {
  labelValid: 'product_family_members_label_valid',
  colourHexValid: 'product_family_members_colour_hex_valid',
  colourAxis: 'product_family_members_colour_axis',
  objectOnly: 'product_family_members_object_only',
  notBundle: 'product_family_members_not_bundle',
  vendorMatch: 'product_family_members_vendor_match',
  productVendorImmutable: 'products_vendor_immutable',
  familyVendorImmutable: 'product_families_vendor_immutable',
  /** Unique violations (SQLSTATE 23505). */
  oneDefault: 'product_family_members_one_default',
  labelUnique: 'product_family_members_family_id_label_key',
} as const;

/** True when the label satisfies the database CHECK: 1..40 characters, no leading/trailing space. */
export function isValidFamilyLabel(label: string): boolean {
  // Postgres btrim(label) strips spaces only, char_length counts code points; spread counts code points too.
  return [...label].length >= 1 && [...label].length <= FAMILY_LABEL_MAX_LENGTH && label === label.replace(/^ +| +$/g, '');
}

/** Application-layer reasons (the database reports all of them as `product_family_members_label_valid`). */
export const FAMILY_LABEL_PROBLEMS = {
  forbiddenCharacters: 'family_label_forbidden_characters',
  notNfc: 'family_label_not_nfc',
} as const;

/** NFC-normalise a label. Call this on every label (DTO, importer) BEFORE validating or storing it. */
export function normalizeFamilyLabel(label: string): string {
  return label.normalize('NFC');
}

/**
 * Control (Cc), format (Cf: zero-width, bidi marks, BOM, soft hyphen, ...), line/paragraph separator (Zl, Zp) characters and every
 * space separator (Zs) other than U+0020. Mirrors the character class of the database CHECK `product_family_members_label_valid`;
 * the db-check proves both agree for every BMP code point. 05v-2 DTO and the importer must apply it (the database is the backstop).
 */
export function hasFamilyLabelForbiddenCharacters(label: string): boolean {
  return /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label) || /[^\P{Zs} ]/u.test(label);
}

/** The application-layer problem with a label, or null. (Length/trim problems are `isValidFamilyLabel`.) */
export function familyLabelProblem(label: string): string | null {
  if (hasFamilyLabelForbiddenCharacters(label)) return FAMILY_LABEL_PROBLEMS.forbiddenCharacters;
  if (label !== normalizeFamilyLabel(label)) return FAMILY_LABEL_PROBLEMS.notNfc;
  return null;
}

/** Full rule: the length/trim rule plus no forbidden characters plus NFC. Equivalent to the database CHECK. */
export function isAcceptableFamilyLabel(label: string): boolean {
  return isValidFamilyLabel(label) && familyLabelProblem(label) === null;
}

export function isValidFamilyColourHex(value: string): boolean {
  return FAMILY_COLOUR_HEX_PATTERN.test(value);
}

/** A swatch colour is only meaningful for colour-bearing axes (product_family_members_colour_axis). */
export function familyAxisAllowsColour(axis: FamilyAxisName): boolean {
  return axis === 'COLOUR' || axis === 'COLOUR_SIZE';
}

export interface FamilyMemberInput {
  label: string;
  axis: FamilyAxisName;
  colourHex: string | null;
  isDefault: boolean;
}

/** Returns the stable database constraint name a single member row would be refused with, or null (use `familyLabelProblem` for the finer application reason) when it is acceptable. */
export function familyMemberProblem(member: FamilyMemberInput): string | null {
  if (!isValidFamilyLabel(member.label)) return FAMILY_CONSTRAINTS.labelValid;
  if (familyLabelProblem(member.label) !== null) return FAMILY_CONSTRAINTS.labelValid;
  if (member.colourHex !== null) {
    if (!isValidFamilyColourHex(member.colourHex)) return FAMILY_CONSTRAINTS.colourHexValid;
    if (!familyAxisAllowsColour(member.axis)) return FAMILY_CONSTRAINTS.colourAxis;
  }
  return null;
}
