import { pickCurrentValidated, productPlacement } from '@keyif/scene-engine';
import { ConflictException, Logger } from '@nestjs/common';
import { Prisma, type AnchorType } from '../generated/prisma/client';
import { type PrismaService } from '../prisma/prisma.service';
import { hasRequiredPlacement, isObjectProduct } from './object-product';
import { PLACEMENT_CATEGORY_SELECT } from './placement';
import {
  FAMILY_ERROR_CODES,
  FAMILY_MAX_MEMBERS,
  FAMILY_MEMBER_NOT_BUNDLE_MESSAGE,
  FAMILY_PICKER_AXES,
  familyUnionAxis,
  isOrdinalLabel,
  isPickerMember,
  type FamilyAxisName,
} from './product-families';
import { PUBLIC_PRODUCT_INPUT, publicWhere } from './public-where';

/** The only Prisma surface the preflight needs; satisfied by PrismaService and by a transaction client. */
export type ProductFamilyDb = Pick<Prisma.TransactionClient, 'productFamilyMember'>;

/**
 * CV2-05v-2c: vendor PATCH preflight. A family member must stay an ordinary object product, so turning one into a bundle
 * is refused with 409 `FAMILY_MEMBER_NOT_BUNDLE` before any bundle validation or write (the deferred database trigger
 * `product_family_members_not_bundle` is the backstop for a race, and the exception filter maps it to the same 409).
 * `prospectiveIsBundle` is the flag the product would have after the PATCH (`dto.isBundle ?? product.isBundle`).
 */
export async function assertFamilyMemberNotBundle(db: ProductFamilyDb, productId: string, prospectiveIsBundle: boolean): Promise<void> {
  if (!prospectiveIsBundle) return;
  const member = await db.productFamilyMember.findUnique({ where: { productId }, select: { productId: true } });
  if (member) throw new ConflictException({ code: FAMILY_ERROR_CODES.memberNotBundle, message: FAMILY_MEMBER_NOT_BUNDLE_MESSAGE });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// CV2-05v-2a: the read contract (cards, detail, lazy family route, editor batch)
// ---------------------------------------------------------------------------------------------------------------------------------

/** How a swatch is drawn: a colour dot, a text chip, or the member's own photo (an ordinal `Seçenek <n>` label no word tells apart). */
export type FamilyChip = 'colour' | 'text' | 'photo';

export interface FamilySwatch {
  productId: string;
  slug: string;
  label: string;
  axis: FamilyAxisName;
  colourHex: string | null;
  chip: FamilyChip;
  thumbnailUrl: string | null;
  /** The member satisfies the whole current list predicate (callers without a request predicate: visible = matches). */
  matches: boolean;
  /** A current VALIDATED asset exists. */
  has3d: boolean;
}

export interface ProductCardFamily {
  id: string;
  /** Visible picker members, this card's product included. */
  memberCount: number;
  /** `familyUnionAxis` over the visible picker members. */
  axis: FamilyAxisName;
  priceMin: number;
  priceMax: number;
  /** This card's product first, then `sort_order`, at most `FAMILY_SWATCH_LIMIT`. */
  swatches: FamilySwatch[];
}

export interface FamilyMember extends FamilySwatch {
  selected: boolean;
  /** false only for the requested row of the by-id route when it is INACTIVE or taken down. */
  available: boolean;
  price: number;
  currency: string;
  width: number;
  depth: number;
  height: number;
  anchorType: AnchorType;
  allowedAnchors: AnchorType[];
}

export interface ProductFamilyDetail {
  id: string;
  axis: FamilyAxisName;
  members: FamilyMember[];
}

export const FAMILY_SWATCH_LIMIT = 6;

const logger = new Logger('ProductFamilies');

/** `<column>::text = ANY(<allow-list>)`: the picker allow-list in SQL (never `<> 'MOUNT'`, see `isPickerMember`). */
export function pickerAxisSql(column: 'm.axis' | 'm2.axis'): Prisma.Sql {
  return Prisma.sql`${Prisma.raw(column)}::text = ANY(${[...FAMILY_PICKER_AXES]}::text[])`;
}

/** photo for an ordinal label, colour for a swatch colour, else text (spec 4.2). */
export function familyChip(label: string, colourHex: string | null): FamilyChip {
  if (isOrdinalLabel(label)) return 'photo';
  return colourHex !== null ? 'colour' : 'text';
}

const MEMBER_PRODUCT_SELECT = {
  id: true,
  slug: true,
  kind: true,
  isBundle: true,
  status: true,
  deletedAt: true,
  takenDownAt: true,
  price: true,
  currency: true,
  width: true,
  depth: true,
  height: true,
  anchorType: true,
  fixtureType: true,
  category: { select: PLACEMENT_CATEGORY_SELECT },
  images: { orderBy: { sortOrder: 'asc' as const }, take: 1, select: { url: true } },
  assets: { where: { isCurrent: true, status: 'VALIDATED' as const }, select: { id: true, isCurrent: true, status: true }, orderBy: { version: 'desc' as const }, take: 1 },
} satisfies Prisma.ProductSelect;

const MEMBER_SELECT = {
  familyId: true,
  productId: true,
  label: true,
  axis: true,
  colourHex: true,
  isDefault: true,
  sortOrder: true,
  product: { select: MEMBER_PRODUCT_SELECT },
} satisfies Prisma.ProductFamilyMemberSelect;

type MemberRecord = Prisma.ProductFamilyMemberGetPayload<{ select: typeof MEMBER_SELECT }>;

/** One member narrowed to what the DTOs need (never half-filled: a row that fails the object/placement guards is dropped). */
export interface FamilyMemberRow {
  familyId: string;
  productId: string;
  slug: string;
  label: string;
  axis: FamilyAxisName;
  colourHex: string | null;
  isDefault: boolean;
  sortOrder: number;
  price: number;
  currency: string;
  width: number;
  depth: number;
  height: number;
  anchorType: AnchorType;
  allowedAnchors: AnchorType[];
  thumbnailUrl: string | null;
  has3d: boolean;
  /** The product itself is publicly visible (PUBLIC_WHERE). */
  visible: boolean;
}

/** Narrows a stored member to a row, or null when it must not be rendered (non-picker axis, not an object, no geometry, bundle). */
export function toMemberRow(record: MemberRecord): FamilyMemberRow | null {
  const p = record.product;
  if (!isPickerMember(record.axis)) return null;
  if (!isObjectProduct(p) || p.isBundle || !hasRequiredPlacement(p)) return null;
  const { allowedAnchors } = productPlacement(p, p.category.placementRule);
  return {
    familyId: record.familyId,
    productId: record.productId,
    slug: p.slug,
    label: record.label,
    axis: record.axis,
    colourHex: record.colourHex,
    isDefault: record.isDefault,
    sortOrder: record.sortOrder,
    price: Number(p.price),
    currency: p.currency,
    width: p.width,
    depth: p.depth,
    height: p.height,
    anchorType: p.anchorType,
    allowedAnchors,
    thumbnailUrl: p.images[0]?.url ?? null,
    has3d: pickCurrentValidated(p.assets) !== null,
    visible: p.status === 'ACTIVE' && p.deletedAt === null && p.takenDownAt === null,
  };
}

const byMemberOrder = (a: FamilyMemberRow, b: FamilyMemberRow): number => a.sortOrder - b.sortOrder || (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0);

/**
 * Groups visible picker member rows by family and keeps only the effective families: at least two visible members, at most
 * `FAMILY_MAX_MEMBERS` (a corrupt larger family fails closed and is logged, never truncated into a different set).
 */
export function effectiveFamilies(rows: readonly FamilyMemberRow[]): Map<string, FamilyMemberRow[]> {
  const grouped = new Map<string, FamilyMemberRow[]>();
  for (const row of rows) {
    if (!row.visible) continue;
    const list = grouped.get(row.familyId);
    if (list) list.push(row);
    else grouped.set(row.familyId, [row]);
  }
  for (const [familyId, members] of [...grouped]) {
    if (members.length > FAMILY_MAX_MEMBERS) {
      logger.error(`product family ${familyId} has ${members.length} visible members (limit ${FAMILY_MAX_MEMBERS}); treated as no family`);
      grouped.delete(familyId);
    } else if (members.length < 2) grouped.delete(familyId);
    else members.sort(byMemberOrder);
  }
  return grouped;
}

const toSwatch = (row: FamilyMemberRow, matches: boolean): FamilySwatch => ({
  productId: row.productId,
  slug: row.slug,
  label: row.label,
  axis: row.axis,
  colourHex: row.colourHex,
  chip: familyChip(row.label, row.colourHex),
  thumbnailUrl: row.thumbnailUrl,
  matches,
  has3d: row.has3d,
});

/**
 * The family block of one card. `matching` is the set of member ids that satisfy the request predicate (null = no request
 * predicate, every visible member matches). Null when the card's own product is not among the effective visible members.
 */
export function cardFamilyOf(familyId: string, members: readonly FamilyMemberRow[], cardProductId: string, matching: ReadonlySet<string> | null): ProductCardFamily | null {
  const own = members.find((m) => m.productId === cardProductId);
  if (!own) return null;
  const ordered = [own, ...members.filter((m) => m.productId !== cardProductId)];
  const prices = members.map((m) => m.price);
  return {
    id: familyId,
    memberCount: members.length,
    axis: familyUnionAxis(members.map((m) => m.axis)),
    priceMin: Math.min(...prices),
    priceMax: Math.max(...prices),
    swatches: ordered.slice(0, FAMILY_SWATCH_LIMIT).map((m) => toSwatch(m, matching === null || matching.has(m.productId))),
  };
}

/** The detail block: every visible member (plus the withdrawn requested row on the by-id route), `selected` = the requested product. */
export function familyDetailOf(familyId: string, members: readonly FamilyMemberRow[], selectedProductId: string, withdrawn?: FamilyMemberRow | null): ProductFamilyDetail {
  const all = withdrawn && !members.some((m) => m.productId === withdrawn.productId) ? [...members, withdrawn].sort(byMemberOrder) : [...members];
  return {
    id: familyId,
    axis: familyUnionAxis(members.map((m) => m.axis)),
    members: all.map((m) => ({
      ...toSwatch(m, true),
      selected: m.productId === selectedProductId,
      available: m.visible,
      price: m.price,
      currency: m.currency,
      width: m.width,
      depth: m.depth,
      height: m.height,
      anchorType: m.anchorType,
      allowedAnchors: m.allowedAnchors,
    })),
  };
}

const VISIBLE_MEMBER_WHERE = { axis: { in: [...FAMILY_PICKER_AXES] }, product: PUBLIC_PRODUCT_INPUT } satisfies Prisma.ProductFamilyMemberWhereInput;

type FamilyReadDb = Pick<PrismaService, 'productFamilyMember' | '$queryRaw'>;

const compact = <T>(xs: (T | null)[]): T[] => xs.filter((x): x is T => x !== null);

/**
 * The family blocks of a page of cards: ONE batched member query for the whole page (members of every family that any
 * card belongs to), plus one predicate query when `where` is given (`matches`). Cards without an effective family are absent.
 */
export async function familiesForCards(db: FamilyReadDb, cardIds: readonly string[], where?: Prisma.Sql): Promise<Map<string, ProductCardFamily>> {
  const out = new Map<string, ProductCardFamily>();
  if (cardIds.length === 0) return out;
  const records = await db.productFamilyMember.findMany({
    where: { ...VISIBLE_MEMBER_WHERE, family: { members: { some: { productId: { in: [...cardIds] } } } } },
    select: MEMBER_SELECT,
    orderBy: [{ familyId: 'asc' }, { sortOrder: 'asc' }, { productId: 'asc' }],
  });
  if (records.length === 0) return out;
  const families = effectiveFamilies(compact(records.map(toMemberRow)));
  if (families.size === 0) return out;
  const cardSet = new Set(cardIds);
  let matching: Set<string> | null = null;
  if (where) {
    const memberIds = [...families.values()].flatMap((rows) => rows.map((r) => r.productId));
    const hits = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT p.id FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id WHERE ${where} AND p.id = ANY(${memberIds}::text[])`);
    matching = new Set(hits.map((h) => h.id));
  }
  for (const [familyId, members] of families) {
    for (const member of members) {
      if (!cardSet.has(member.productId)) continue;
      const block = cardFamilyOf(familyId, members, member.productId, matching);
      if (block) out.set(member.productId, block);
    }
  }
  return out;
}

/** `GET /products/:slug`: the family of one visible product, or null. */
export async function familyForDetail(db: FamilyReadDb, productId: string): Promise<ProductFamilyDetail | null> {
  const own = await db.productFamilyMember.findUnique({ where: { productId }, select: { familyId: true } });
  if (!own) return null;
  return familyDetailById(db, own.familyId, productId, null);
}

async function familyDetailById(db: FamilyReadDb, familyId: string, selectedProductId: string, withdrawn: FamilyMemberRow | null): Promise<ProductFamilyDetail | null> {
  const records = await db.productFamilyMember.findMany({
    where: { ...VISIBLE_MEMBER_WHERE, familyId },
    select: MEMBER_SELECT,
    orderBy: [{ sortOrder: 'asc' }, { productId: 'asc' }],
  });
  const members = effectiveFamilies(compact(records.map(toMemberRow))).get(familyId);
  if (!members) return null;
  if (!withdrawn && !members.some((m) => m.productId === selectedProductId)) return null;
  return familyDetailOf(familyId, members, selectedProductId, withdrawn);
}

/**
 * `GET /products/:id/family`. The requested product itself may be INACTIVE or taken down (the by-id exception shared with
 * `editorBatch`: it is returned as `available: false` in the already-public shape); a DRAFT, deleted or unknown product
 * yields null and never the family of its public siblings.
 */
export async function familyForProductId(db: FamilyReadDb, productId: string): Promise<ProductFamilyDetail | null> {
  const record = await db.productFamilyMember.findUnique({ where: { productId }, select: MEMBER_SELECT });
  if (!record) return null;
  const row = toMemberRow(record);
  if (!row) return null;
  const p = record.product;
  const withdrawnOnly = row.visible ? false : p.deletedAt === null && (p.status === 'INACTIVE' || p.takenDownAt !== null);
  if (!row.visible && !withdrawnOnly) return null;
  return familyDetailById(db, record.familyId, productId, row.visible ? null : row);
}

export interface EditorFamilyInfo {
  familyId: string;
  /** The member's own axis (the swap guard); can be a non-picker value. */
  familyAxis: string;
  /** Visible picker members of the family (0 never happens for a member; 1 means an ineffective family). */
  familyMemberCount: number;
}

/** Editor batch: one grouped query for the requested ids; includes withdrawn placed siblings (`familyId` stays so they can swap out). */
export async function editorFamilyInfo(db: FamilyReadDb, ids: readonly string[]): Promise<Map<string, EditorFamilyInfo>> {
  const out = new Map<string, EditorFamilyInfo>();
  if (ids.length === 0) return out;
  const rows = await db.$queryRaw<{ productId: string; familyId: string; axis: string; count: number }[]>(Prisma.sql`
    SELECT m.product_id AS "productId", m.family_id AS "familyId", m.axis::text AS axis,
           (SELECT count(*)::int FROM product_family_members m2
              JOIN products p2 ON p2.id = m2.product_id JOIN vendor_profiles v2 ON v2.id = p2.vendor_id
             WHERE m2.family_id = m.family_id AND ${publicWhere('p2', 'v2')} AND ${pickerAxisSql('m2.axis')}) AS count
      FROM product_family_members m WHERE m.product_id = ANY(${[...ids]}::text[])`);
  for (const r of rows) out.set(r.productId, { familyId: r.familyId, familyAxis: r.axis, familyMemberCount: r.count });
  return out;
}

