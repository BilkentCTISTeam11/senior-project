import { pickCurrentValidated, productPlacement } from '@keyif/scene-engine';
import { ConflictException, Logger } from '@nestjs/common';
import { Prisma, type AnchorType } from '../generated/prisma/client';
import { type PrismaService } from '../prisma/prisma.service';
import { ProductSort } from './dto/product-query.dto';
import { hasRequiredPlacement, isObjectProduct } from './object-product';
import { PLACEMENT_CATEGORY_SELECT } from './placement';
import {
  FAMILY_ERROR_CODES,
  FAMILY_MAX_MEMBERS,
  FAMILY_MEMBER_NOT_BUNDLE_MESSAGE,
  FAMILY_PICKER_AXES,
  familyPickerScopeOf,
  familyUnionAxis,
  isOrdinalLabel,
  isPickerMember,
  type FamilyAxisName,
  type FamilyPickerScope,
} from './product-families';
import { PUBLIC_PRODUCT_INPUT, PUBLIC_WHERE, publicWhere } from './public-where';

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

/** CV2-05v-3c: the read-only family context of a vendor's own listing. */
export interface VendorFamilyContext {
  id: string;
  /** The listing's own option label. */
  label: string;
  /** Options of the family that are not deleted (the vendor's drafts and hidden listings count). */
  memberCount: number;
}

type VendorFamilyDb = Pick<Prisma.TransactionClient, 'productFamilyMember'>;

/**
 * The family context of a page of the vendor's own listings: ONE member query plus ONE grouped count, whatever the page size.
 * Listings without a family are absent from the map. A family belongs to one vendor (database trigger), so the counts never
 * include another vendor's products.
 */
export async function vendorFamilyContexts(db: VendorFamilyDb, productIds: readonly string[]): Promise<Map<string, VendorFamilyContext>> {
  const out = new Map<string, VendorFamilyContext>();
  if (productIds.length === 0) return out;
  const own = await db.productFamilyMember.findMany({ where: { productId: { in: [...productIds] } }, select: { productId: true, familyId: true, label: true } });
  if (own.length === 0) return out;
  const counts = await db.productFamilyMember.groupBy({
    by: ['familyId'],
    where: { familyId: { in: [...new Set(own.map((m) => m.familyId))] }, product: { deletedAt: null } },
    _count: { _all: true },
  });
  const byFamily = new Map(counts.map((c) => [c.familyId, c._count._all]));
  for (const m of own) out.set(m.productId, { id: m.familyId, label: m.label, memberCount: byFamily.get(m.familyId) ?? 0 });
  return out;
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
  /** CV2-04g S4: where a size picker may appear (`EDITOR` = only in the editor); an absent value (older API) means `ALL`. */
  pickerScope: FamilyPickerScope;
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
  /** CV2-04g S4: same value as the card block, from the same helper. */
  pickerScope: FamilyPickerScope;
  members: FamilyMember[];
}

export const FAMILY_SWATCH_LIMIT = 6;

const logger = new Logger('ProductFamilies');

/** `<column>::text = ANY(<allow-list>)`: the picker allow-list in SQL (never `<> 'MOUNT'`, see `isPickerMember`). */
export function pickerAxisSql(column: 'm.axis' | 'm2.axis' | 'm3.axis'): Prisma.Sql {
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
  /** CV2-04g S4: the slug of the member's category (the leaf it is filed in), for `familyPickerScopeOf`. */
  categorySlug: string;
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
    categorySlug: p.category.slug,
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
    pickerScope: familyPickerScopeOf(members),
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
    pickerScope: familyPickerScopeOf(members),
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
 * `editorBatch`: it is returned as `available: false` in the already-public shape); a DRAFT (also a taken-down one), deleted or unknown product
 * yields null and never the family of its public siblings.
 */
export async function familyForProductId(db: FamilyReadDb, productId: string): Promise<ProductFamilyDetail | null> {
  const record = await db.productFamilyMember.findUnique({ where: { productId }, select: MEMBER_SELECT });
  if (!record) return null;
  const row = toMemberRow(record);
  if (!row) return null;
  const p = record.product;
  // Only a product the vendor had published (ACTIVE or INACTIVE) can be "withdrawn"; a DRAFT stays null even when it was also taken down.
  const withdrawnOnly = row.visible ? false : p.deletedAt === null && (p.status === 'ACTIVE' || p.status === 'INACTIVE') && (p.status === 'INACTIVE' || p.takenDownAt !== null);
  if (!row.visible && !withdrawnOnly) return null;
  return familyDetailById(db, record.familyId, productId, row.visible ? null : row);
}

export interface FamilyCanonical {
  /** The family's default visible member, else its first visible one by `sort_order`. */
  slug: string;
  /** The newest content change among the visible members (the sitemap's `lastmod`). */
  lastmod: Date;
}

/**
 * CV2-05v-8 §3.1: the canonical page of each member of an effective family, keyed by member product id; a product that is absent is its
 * own canonical. One member query whatever the number of families. `visible` is what the caller's pages serve (public, recess gate).
 */
export async function familyCanonicals(
  db: Pick<PrismaService, 'productFamilyMember'>,
  visible: Prisma.ProductWhereInput,
  familyId?: string,
): Promise<Map<string, FamilyCanonical>> {
  const records = await db.productFamilyMember.findMany({
    where: { axis: VISIBLE_MEMBER_WHERE.axis, product: visible, ...(familyId ? { familyId } : {}) },
    select: { ...MEMBER_SELECT, product: { select: { ...MEMBER_PRODUCT_SELECT, contentUpdatedAt: true } } },
  });
  const changed = new Map(records.map((r) => [r.productId, r.product.contentUpdatedAt]));
  const out = new Map<string, FamilyCanonical>();
  for (const members of effectiveFamilies(compact(records.map(toMemberRow))).values()) {
    const slug = (members.find((m) => m.isDefault) ?? members[0]!).slug;
    const lastmod = new Date(Math.max(...members.map((m) => changed.get(m.productId)!.getTime())));
    for (const m of members) out.set(m.productId, { slug, lastmod });
  }
  return out;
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


// ---------------------------------------------------------------------------------------------------------------------------------
// CV2-05v-2b: one card per family
// ---------------------------------------------------------------------------------------------------------------------------------

/** `m.product_id IS NULL OR picker(m.axis)`: a standalone product or a picker member; a non-picker member is never a card. */
const CARD_MEMBER_FILTER = Prisma.sql`(m.product_id IS NULL OR ${pickerAxisSql('m.axis')})`;

/**
 * Families with more than `FAMILY_MAX_MEMBERS` visible picker members (corrupt data: the importer and the planner refuse them). The cards
 * treat such a family as "no family" (`effectiveFamilies`), so the collapse must too: every member then lists as an ordinary card
 * instead of 40+ products vanishing behind one card without a picker.
 */
const OVERSIZED_FAMILIES = Prisma.sql`(
  SELECT m3.family_id FROM product_family_members m3
    JOIN products p3 ON p3.id = m3.product_id JOIN vendor_profiles v3 ON v3.id = p3.vendor_id
   WHERE ${publicWhere('p3', 'v3')} AND ${pickerAxisSql('m3.axis')}
   GROUP BY m3.family_id HAVING count(*) > ${FAMILY_MAX_MEMBERS})`;

/** The family a joined member row groups by: its family, or NULL for a standalone product and for a member of an oversized family. */
const EFFECTIVE_FAMILY = Prisma.sql`(CASE WHEN m.family_id IN ${OVERSIZED_FAMILIES} THEN NULL ELSE m.family_id END)`;

/** Grouping id of a product row: its (effective) family, else the product itself. */
const GID = Prisma.sql`coalesce(${EFFECTIVE_FAMILY}, p.id)`;

/**
 * MOD-8 §2.1/§6.10: the ACTIVE modular system of a product row, as `sr.system_id` (NULL for a product of no system and for one
 * of a DRAFT or HIDDEN system, which therefore lists as an ordinary card). A LATERAL `LIMIT 1` and not a plain join: a product
 * mapped through its variants has one mapping row per variant (`modular_system_products_variant_uniq`), all of the same system
 * (MOD-1b one_system trigger), so a plain join would repeat the row. Uses `modular_system_products_product_id_idx`.
 */
const SERIES_JOIN = Prisma.sql`
        LEFT JOIN LATERAL (
        SELECT ms.system_id FROM modular_system_products ms JOIN modular_systems s ON s.id = ms.system_id
         WHERE ms.product_id = p.id AND s.status = 'ACTIVE' LIMIT 1) sr ON true`;

/** MOD-8: with the series collapse, the modules of one ACTIVE system are one group ahead of their family (`coalesce(series, family, id)`). */
const SERIES_GID = Prisma.sql`coalesce(sr.system_id, ${EFFECTIVE_FAMILY}, p.id)`;

/**
 * MOD-8 §6.4: with the series collapse a module stays in its series card even when it is a non-picker family member (which
 * is otherwise never a card).
 */
const SERIES_MEMBER_FILTER = Prisma.sql`(sr.system_id IS NOT NULL OR ${CARD_MEMBER_FILTER})`;

/** The grouping pieces of one collapse: off = the CV2-05v-2b SQL unchanged (byte-identical), on = MOD-8 series grouping. */
const grouping = (series: boolean) =>
  series
    ? { gid: SERIES_GID, join: SERIES_JOIN, memberFilter: SERIES_MEMBER_FILTER }
    : { gid: GID, join: Prisma.empty, memberFilter: CARD_MEMBER_FILTER };

export interface CollapseOptions {
  /** The finished list predicate over `p` and `v` (PUBLIC_WHERE included). */
  where: Prisma.Sql;
  sort: ProductSort;
  /** The trimmed search query, when one is set. */
  query?: string;
  limit: number;
  offset: number;
  /**
   * MOD-8: also collapse the modules of one ACTIVE modular system to one card. The caller passes it only when the request
   * asks for it AND MODULAR_ENABLED is on; absent/false keeps the SQL byte-identical to CV2-05v-2b.
   */
  series?: boolean;
}

/**
 * Ids of one page of the collapsed listing (spec 4.5). Filters run per member first; the result is then reduced to one
 * representative per `gid = coalesce(family_id, product id)` and ordered by the representative's own columns (`newest` by
 * the family age instead). Every ordering ends in the member id, so OFFSET paging is stable. With no family rows every group
 * is one product and the order equals the pre-family listing exactly.
 */
export function collapsedIdsSql(o: CollapseOptions): Prisma.Sql {
  const ranked = o.sort === ProductSort.RELEVANCE && !!o.query;
  const newest = o.sort === ProductSort.NEWEST;
  const series = o.series === true;
  const g = grouping(series);
  const rankColumn = ranked ? Prisma.sql`, ts_rank_cd(p."searchVector", keyif_search_query(${o.query}))::float8 AS rank` : Prisma.empty;
  // MOD-8: a series is as old as its oldest visible mapped product (the family rule, over the system's mapping).
  const ageColumn = newest
    ? series
      ? Prisma.sql`, coalesce(sa.series_created_at, fa.family_created_at, p.created_at) AS family_created_at`
      : Prisma.sql`, coalesce(fa.family_created_at, p.created_at) AS family_created_at`
    : Prisma.empty;
  const ageJoin = newest
    ? Prisma.sql`LEFT JOIN (
        SELECT m2.family_id, min(p2.created_at) AS family_created_at
          FROM product_family_members m2 JOIN products p2 ON p2.id = m2.product_id JOIN vendor_profiles v2 ON v2.id = p2.vendor_id
         WHERE ${publicWhere('p2', 'v2')} AND ${pickerAxisSql('m2.axis')} GROUP BY m2.family_id) fa ON fa.family_id = ${EFFECTIVE_FAMILY}`
    : Prisma.empty;
  const seriesAgeJoin =
    newest && series
      ? Prisma.sql`
        LEFT JOIN (
        SELECT ms2.system_id, min(p2.created_at) AS series_created_at
          FROM modular_system_products ms2 JOIN products p2 ON p2.id = ms2.product_id JOIN vendor_profiles v2 ON v2.id = p2.vendor_id
         WHERE ${publicWhere('p2', 'v2')} GROUP BY ms2.system_id) sa ON sa.system_id = sr.system_id`
      : Prisma.empty;
  // MOD-8 §2.1: a series has no default member, so its representative is a popular, cheap module (place_count DESC, price ASC,
  // id ASC). The two series columns are NULL outside a series and `is_default`/`member_order` are constant inside one, so a
  // family keeps `is_default DESC, member_order ASC, id ASC` exactly.
  const defaultFirst = series
    ? Prisma.sql`series_place DESC NULLS LAST, series_price ASC NULLS LAST, is_default DESC, member_order ASC, id ASC`
    : Prisma.sql`is_default DESC, member_order ASC, id ASC`;
  const memberColumns = series
    ? Prisma.sql`CASE WHEN sr.system_id IS NULL THEN coalesce(m.is_default, false) ELSE false END AS is_default,
             CASE WHEN sr.system_id IS NULL THEN coalesce(m.sort_order, 0) ELSE 0 END AS member_order,
             CASE WHEN sr.system_id IS NULL THEN NULL ELSE p.place_count END AS series_place,
             CASE WHEN sr.system_id IS NULL THEN NULL ELSE p.price END AS series_price`
    : Prisma.sql`coalesce(m.is_default, false) AS is_default, coalesce(m.sort_order, 0) AS member_order`;
  const repOrder =
    o.sort === ProductSort.PRICE_ASC
      ? Prisma.sql`price ASC, ${defaultFirst}`
      : o.sort === ProductSort.PRICE_DESC
        ? Prisma.sql`price DESC, ${defaultFirst}`
        : ranked
          ? Prisma.sql`rank DESC, ${defaultFirst}`
          : defaultFirst;
  const finalOrder =
    o.sort === ProductSort.PRICE_ASC
      ? Prisma.sql`price ASC, created_at DESC, id ASC`
      : o.sort === ProductSort.PRICE_DESC
        ? Prisma.sql`price DESC, created_at DESC, id ASC`
        : newest
          ? Prisma.sql`family_created_at DESC, gid ASC, id ASC`
          : ranked
            ? Prisma.sql`rank DESC, created_at DESC, id ASC`
            : Prisma.sql`place_count DESC, view_count DESC, created_at DESC, id ASC`;
  return Prisma.sql`
    WITH matched AS (
      SELECT p.id, ${g.gid} AS gid, ${memberColumns},
             p.price, p.created_at, p.place_count, p.view_count${rankColumn}${ageColumn}
        FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
        LEFT JOIN product_family_members m ON m.product_id = p.id${g.join}
        ${ageJoin}${seriesAgeJoin}
       WHERE ${o.where} AND ${g.memberFilter}
    ), reps AS (
      SELECT DISTINCT ON (gid) * FROM matched ORDER BY gid, ${repOrder}
    )
    SELECT id FROM reps ORDER BY ${finalOrder} LIMIT ${o.limit} OFFSET ${o.offset}`;
}

/** `total` of the collapsed listing: distinct groups among the members that match (MOD-8: a series counts once with `series`). */
export function collapsedCountSql(where: Prisma.Sql, o: { series?: boolean } = {}): Prisma.Sql {
  const g = grouping(o.series === true);
  return Prisma.sql`
    SELECT count(DISTINCT ${g.gid})::bigint AS count
      FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
      LEFT JOIN product_family_members m ON m.product_id = p.id${g.join}
     WHERE ${where} AND ${g.memberFilter}`;
}

export interface FamilyAgeOptions {
  /** Extra predicate over `p` (vendor page: `p.vendor_id = ...`). */
  extra?: Prisma.Sql;
  /** Only groups whose family age (min created_at over all visible members) is at or after this instant (home NEW_ARRIVALS). */
  since?: Date;
  limit: number;
}

/**
 * Representative ids of the newest groups by FAMILY age = min(created_at) over every visible picker member of the family
 * (attaching fresh siblings to an old anchor never makes the family new). The representative is the default member.
 * Ordered by age, group id, member id.
 */
export function newestGroupsSql(o: FamilyAgeOptions): Prisma.Sql {
  const extra = o.extra ?? Prisma.sql`TRUE`;
  if (o.since) {
    // Windowed: a group is in the window only when ALL its visible members are, so start from the recent products and
    // drop the groups that have an older visible member (the common case stays an index range scan on created_at).
    const since = o.since.toISOString();
    return Prisma.sql`
      WITH recent AS (
        SELECT p.id, ${GID} AS gid, p.created_at, coalesce(m.is_default, false) AS is_default, coalesce(m.sort_order, 0) AS member_order
          FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
          LEFT JOIN product_family_members m ON m.product_id = p.id
         WHERE ${PUBLIC_WHERE} AND ${extra} AND p.created_at >= ${since}::timestamp AND ${CARD_MEMBER_FILTER}
           AND (${EFFECTIVE_FAMILY} IS NULL OR NOT EXISTS (
                 SELECT 1 FROM product_family_members m2 JOIN products p2 ON p2.id = m2.product_id JOIN vendor_profiles v2 ON v2.id = p2.vendor_id
                  WHERE m2.family_id = ${EFFECTIVE_FAMILY} AND ${publicWhere('p2', 'v2')} AND ${pickerAxisSql('m2.axis')} AND p2.created_at < ${since}::timestamp))
      ), aged AS (
        SELECT gid, min(created_at) AS family_created_at FROM recent GROUP BY gid
      ), reps AS (
        SELECT DISTINCT ON (gid) gid, id FROM recent ORDER BY gid, is_default DESC, member_order ASC, id ASC
      )
      SELECT reps.id FROM reps JOIN aged ON aged.gid = reps.gid ORDER BY aged.family_created_at DESC, reps.gid ASC, reps.id ASC LIMIT ${o.limit}`;
  }
  return Prisma.sql`
    WITH visible AS (
      SELECT p.id, ${GID} AS gid, p.created_at, coalesce(m.is_default, false) AS is_default, coalesce(m.sort_order, 0) AS member_order
        FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
        LEFT JOIN product_family_members m ON m.product_id = p.id
       WHERE ${PUBLIC_WHERE} AND ${extra} AND ${CARD_MEMBER_FILTER}
    ), aged AS (
      SELECT gid, min(created_at) AS family_created_at FROM visible GROUP BY gid
    ), reps AS (
      SELECT DISTINCT ON (gid) gid, id FROM visible ORDER BY gid, is_default DESC, member_order ASC, id ASC
    )
    SELECT reps.id FROM reps JOIN aged ON aged.gid = reps.gid ORDER BY aged.family_created_at DESC, reps.gid ASC, reps.id ASC LIMIT ${o.limit}`;
}

/** Ids of the newest groups (see `newestGroupsSql`), in order. */
export async function newestGroupIds(db: FamilyReadDb, o: FamilyAgeOptions): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>(newestGroupsSql(o));
  return rows.map((r) => r.id);
}

/** "Other from vendor": the vendor's most placed groups, one representative each, excluding the given product's own family. */
export async function otherFromVendorIds(db: FamilyReadDb, vendorId: string, productId: string, limit: number): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    WITH own AS (SELECT coalesce((SELECT m.family_id FROM product_family_members m WHERE m.product_id = ${productId} AND m.family_id NOT IN ${OVERSIZED_FAMILIES}), ${productId}) AS gid),
    visible AS (
      SELECT p.id, ${GID} AS gid, p.place_count, coalesce(m.is_default, false) AS is_default, coalesce(m.sort_order, 0) AS member_order
        FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
        LEFT JOIN product_family_members m ON m.product_id = p.id
       WHERE ${PUBLIC_WHERE} AND p.vendor_id = ${vendorId} AND ${CARD_MEMBER_FILTER}
         AND ${GID} <> (SELECT gid FROM own)
    ), reps AS (
      SELECT DISTINCT ON (gid) * FROM visible ORDER BY gid, is_default DESC, member_order ASC, id ASC
    )
    SELECT id FROM reps ORDER BY place_count DESC, id ASC LIMIT ${limit}`);
  return rows.map((r) => r.id);
}

/** Distinct card groups of each vendor's visible products (vendor page and map `productCount`), independent of any card limit. */
export async function groupCountByVendor(db: FamilyReadDb, vendorIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (vendorIds.length === 0) return out;
  const rows = await db.$queryRaw<{ vendorId: string; count: bigint }[]>(Prisma.sql`
    SELECT p.vendor_id AS "vendorId", count(DISTINCT ${GID})::bigint AS count
      FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
      LEFT JOIN product_family_members m ON m.product_id = p.id
     WHERE ${PUBLIC_WHERE} AND p.vendor_id = ANY(${[...vendorIds]}::text[]) AND ${CARD_MEMBER_FILTER}
     GROUP BY p.vendor_id`);
  for (const r of rows) out.set(r.vendorId, Number(r.count));
  return out;
}

/**
 * Category tree inputs: standalone products counted per category, and the distinct family groups present in each category.
 * A node's count is the standalone products of its subtree plus the UNION of its subtree's family sets (a family split across
 * leaves counts once at the parent), computed by the caller.
 */
export async function categoryGroupCounts(db: FamilyReadDb): Promise<{ singles: Map<string, number>; families: Map<string, string[]> }> {
  const [singleRows, familyRows] = await Promise.all([
    db.$queryRaw<{ categoryId: string; count: bigint }[]>(Prisma.sql`
      SELECT p.category_id AS "categoryId", count(*)::bigint AS count
        FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
        LEFT JOIN product_family_members m ON m.product_id = p.id
       WHERE ${PUBLIC_WHERE} AND (m.product_id IS NULL OR (${pickerAxisSql('m.axis')} AND m.family_id IN ${OVERSIZED_FAMILIES}))
       GROUP BY p.category_id`),
    db.$queryRaw<{ categoryId: string; familyId: string }[]>(Prisma.sql`
      SELECT DISTINCT p.category_id AS "categoryId", m.family_id AS "familyId"
        FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
        JOIN product_family_members m ON m.product_id = p.id
       WHERE ${PUBLIC_WHERE} AND ${pickerAxisSql('m.axis')} AND m.family_id NOT IN ${OVERSIZED_FAMILIES}`),
  ]);
  const singles = new Map(singleRows.map((r) => [r.categoryId, Number(r.count)]));
  const families = new Map<string, string[]>();
  for (const r of familyRows) families.set(r.categoryId, [...(families.get(r.categoryId) ?? []), r.familyId]);
  return { singles, families };
}
