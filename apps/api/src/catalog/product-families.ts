/**
 * CV2-05v-1 — product families (colour/size siblings as ordinary products grouped by a membership table).
 *
 * Pure constants, types and validators only: no database access, no Prisma client import. The tables, CHECKs and
 * triggers live in migration 20261029110000_product_families; these values mirror them so the importer, the API
 * services (05v-2) and the tests share one definition. The read contract (visibility predicate, collapse SQL,
 * swatch assembly) arrives with 05v-2a/2b; the write-side guards (error codes, trigger-message mapping) are here since 05v-2c
 * and the vendor PATCH 409 preflight is in product-families.query.ts.
 */

/**
 * Mirrors the `FamilyAxis` enum (05v-1 values first, then the 05v-1b material combinations, in database order); a local union
 * so this module does not depend on a regenerated Prisma client. A future `MOUNT` (CV2-12g) is deliberately not listed: it is
 * not a picker axis (`isPickerMember`).
 */
export const FAMILY_AXES = [
  'COLOUR',
  'SIZE',
  'COLOUR_SIZE',
  'OTHER',
  'MATERIAL',
  'COLOUR_MATERIAL',
  'MATERIAL_SIZE',
  'COLOUR_MATERIAL_SIZE',
] as const;
export type FamilyAxisName = (typeof FAMILY_AXES)[number];

/** The dimensions a member's label expresses. `OTHER` is the empty set (a text or photo chip that is not colour, material or size). */
export interface FamilyAxisFlags {
  colour: boolean;
  material: boolean;
  size: boolean;
}

const AXIS_FLAGS: Record<FamilyAxisName, FamilyAxisFlags> = {
  COLOUR: { colour: true, material: false, size: false },
  SIZE: { colour: false, material: false, size: true },
  COLOUR_SIZE: { colour: true, material: false, size: true },
  OTHER: { colour: false, material: false, size: false },
  MATERIAL: { colour: false, material: true, size: false },
  COLOUR_MATERIAL: { colour: true, material: true, size: false },
  MATERIAL_SIZE: { colour: false, material: true, size: true },
  COLOUR_MATERIAL_SIZE: { colour: true, material: true, size: true },
};

/** colour / material / size flags of an axis value. */
export function familyAxisFlags(axis: FamilyAxisName): FamilyAxisFlags {
  return { ...AXIS_FLAGS[axis] };
}

/** Inverse of `familyAxisFlags`; no flag set means `OTHER`. */
export function familyAxisFromFlags(flags: FamilyAxisFlags): FamilyAxisName {
  const hit = FAMILY_AXES.find((axis) => {
    const f = AXIS_FLAGS[axis];
    return f.colour === flags.colour && f.material === flags.material && f.size === flags.size;
  });
  return hit ?? 'OTHER';
}

/**
 * The allow-list of axes that appear in pickers, cards and swatches: the eight values above. It is an allow-list and never
 * `axis !== 'MOUNT'` (that literal raises an invalid enum value in PostgreSQL and a TS2367 error until CV2-12g adds it, and an
 * allow-list also fails closed for any future axis). Used in TS here, as `FAMILY_PICKER_AXES` in SQL, and mirrored by the client.
 */
export const FAMILY_PICKER_AXES: readonly FamilyAxisName[] = [
  'COLOUR',
  'SIZE',
  'COLOUR_SIZE',
  'MATERIAL',
  'COLOUR_MATERIAL',
  'MATERIAL_SIZE',
  'COLOUR_MATERIAL_SIZE',
  'OTHER',
];
export function isPickerMember(axis: unknown): axis is FamilyAxisName {
  return typeof axis === 'string' && (FAMILY_PICKER_AXES as readonly string[]).includes(axis);
}

/** OR of the flags of the picker members' axes (card/detail `axis`); non-picker values are ignored; no flag means `OTHER`. */
export function familyUnionAxis(axes: readonly unknown[]): FamilyAxisName {
  const union: FamilyAxisFlags = { colour: false, material: false, size: false };
  for (const axis of axes) {
    if (!isPickerMember(axis)) continue;
    const f = AXIS_FLAGS[axis];
    union.colour ||= f.colour;
    union.material ||= f.material;
    union.size ||= f.size;
  }
  return familyAxisFromFlags(union);
}

/**
 * CV2-04g S4 / CV2-16g1a: leaf category slugs whose SIZE families are chosen in the editor only (recessed and surface spots: the
 * size is a fit question that depends on the ceiling; doors, windows and curtains: the size is the opening's, so the leaf width is
 * picked where the opening is). A rename of one of these slugs fails the seed test.
 */
export const EDITOR_ONLY_FAMILY_CATEGORIES: readonly string[] = ['spot', 'kapi', 'pencere', 'perde'];

/** Where a family's option picker appears: everywhere (`ALL`) or only in the editor (`EDITOR`). */
export type FamilyPickerScope = 'ALL' | 'EDITOR';

/**
 * CV2-04g S4: `EDITOR` only when EVERY given (visible) member is filed in an `EDITOR_ONLY_FAMILY_CATEGORIES` leaf and the union
 * axis of the members is exactly `SIZE`; otherwise `ALL`, so a mixed family, a colour family inside `spot` or an empty list
 * keep their picker. The one derivation behind `cardFamilyOf` and `familyDetailOf`.
 */
export function familyPickerScopeOf(
  members: readonly { axis: unknown; categorySlug: string }[],
): FamilyPickerScope {
  if (members.length === 0) return 'ALL';
  if (!members.every((m) => EDITOR_ONLY_FAMILY_CATEGORIES.includes(m.categorySlug))) return 'ALL';
  return familyUnionAxis(members.map((m) => m.axis)) === 'SIZE' ? 'EDITOR' : 'ALL';
}

/** Turkish picker heading of an axis: `Renk`, `Malzeme`, `Boyut`, combinations joined with ` · `, no flag `Seçenekler`. */
export function familyAxisHeading(axis: FamilyAxisName): string {
  const f = AXIS_FLAGS[axis];
  const parts = [f.colour ? 'Renk' : null, f.material ? 'Malzeme' : null, f.size ? 'Boyut' : null].filter((x): x is string => x !== null);
  return parts.length > 0 ? parts.join(' · ') : 'Seçenekler';
}

/**
 * The ordinal fallback label `Seçenek <n>` (a member that no word label tells apart); the UI shows such a member's own photo.
 * A photo-chip member whose mount differs from its anchor's carries the mount phrase: `Seçenek <n> · <mount phrase>`
 * (CV2-05v-6b; parity with `isOrdinalOptionLabel` in `@keyif/catalog-manifest/variant-labels`, asserted by its test).
 */
export const ORDINAL_MOUNT_PHRASES = ['Zemin', 'Duvara monte', 'Tavana monte', 'Yüzey üstü'] as const;
const ORDINAL_LABEL = new RegExp(`^Seçenek [1-9][0-9]*(?: · (?:${ORDINAL_MOUNT_PHRASES.join('|')}))?$`, 'u');
export function isOrdinalLabel(label: string): boolean {
  return ORDINAL_LABEL.test(label);
}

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

/** Stable API error codes of the write-side family guards (CV2-05v-2c); the web maps them in `apiErrors.<CODE>`. */
export const FAMILY_ERROR_CODES = {
  /** A family member cannot be turned into a bundle (vendor PATCH preflight or the database trigger). */
  memberNotBundle: 'FAMILY_MEMBER_NOT_BUNDLE',
  /** Any other family trigger refusal (object-only, vendor match, vendor immutability). */
  constraint: 'FAMILY_CONSTRAINT',
} as const;

export const FAMILY_MEMBER_NOT_BUNDLE_MESSAGE = 'A product that belongs to a product family cannot be a bundle.';

/**
 * The trigger-raised refusals (SQLSTATE 23514) the API maps to a 409, keyed by constraint name, with the exact message the
 * migration raises. The Prisma pg adapter drops the constraint name from its error (it keeps only SQLSTATE and message),
 * so the message is the second identification; a unit test pins these texts to the migration SQL. An unlisted 23514 is
 * never mapped.
 */
export const FAMILY_TRIGGER_MESSAGES = {
  [FAMILY_CONSTRAINTS.objectOnly]: 'A product family member must be an OBJECT product',
  [FAMILY_CONSTRAINTS.notBundle]: 'A product family member cannot be a bundle',
  [FAMILY_CONSTRAINTS.vendorMatch]: 'A product family member must belong to the family vendor',
  [FAMILY_CONSTRAINTS.productVendorImmutable]: 'Product vendor cannot be changed',
  [FAMILY_CONSTRAINTS.familyVendorImmutable]: 'Product family vendor cannot be changed',
} as const;

type FamilyTriggerConstraint = keyof typeof FAMILY_TRIGGER_MESSAGES;

const isFamilyTriggerConstraint = (name: unknown): name is FamilyTriggerConstraint =>
  typeof name === 'string' && Object.prototype.hasOwnProperty.call(FAMILY_TRIGGER_MESSAGES, name);

/**
 * The family trigger constraint a thrown database error stands for, or null. Walks the error, its `cause` and the
 * Prisma wrappers (`meta.driverAdapterError`, including the failed-COMMIT shape of the deferred triggers) looking for
 * SQLSTATE 23514 together with a known constraint name (native `pg` errors) or a known trigger message (Prisma adapter).
 */
export function familyConstraintViolation(error: unknown): FamilyTriggerConstraint | null {
  const seen = new Set<object>();
  const queue: unknown[] = [error];
  while (queue.length > 0 && seen.size < 12) {
    const node = queue.shift();
    if (typeof node !== 'object' || node === null || seen.has(node)) continue;
    seen.add(node);
    const e = node as Record<string, unknown>;
    if ((e.code === '23514' || e.originalCode === '23514') && typeof e.constraint === 'string' && isFamilyTriggerConstraint(e.constraint)) {
      return e.constraint;
    }
    if (e.code === '23514' || e.originalCode === '23514') {
      for (const text of [e.originalMessage, e.message]) {
        const hit = (Object.keys(FAMILY_TRIGGER_MESSAGES) as FamilyTriggerConstraint[]).find((k) => FAMILY_TRIGGER_MESSAGES[k] === text);
        if (hit) return hit;
      }
    }
    const meta = e.meta;
    queue.push(e.cause, e.driverAdapterError, e.originalError, typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>).driverAdapterError : undefined);
  }
  return null;
}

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
  return AXIS_FLAGS[axis].colour;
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
