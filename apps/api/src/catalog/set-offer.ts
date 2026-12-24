import { Prisma } from '../generated/prisma/client';
import { DISPLAY_ONLY_PRODUCT_SELECT, isDisplayOnly } from './display-only';
import { IMPORT_VENDOR_SELECT, isPriceIndicative } from './price-indicative';
import { publicProductInput } from './public-where';

/**
 * OC-43 §5.1: the ONE rule for what a set saves against buying its pieces singly. Computed on every read and never stored, so a
 * changed piece price cannot leave a stale claim. Clients show the figures and never work out their own.
 */
export interface SetOffer {
  /** The pieces' single prices added up, one per membership row (four cushions count four times). */
  partsTotal: number;
  saving: number;
  /** Whole percent, rounded down; null below 1%. */
  savingPercent: number | null;
}

/** Everything `singlePrice` reads. Visibility is not in it: load the rows through `publicProductInput()`. */
export const SINGLE_PRICE_SELECT = {
  id: true,
  price: true,
  currency: true,
  vendor: { select: { slug: true, ...IMPORT_VENDOR_SELECT } },
  ...DISPLAY_ONLY_PRODUCT_SELECT,
  stock: true,
  variants: { select: { priceDelta: true, available: true, stock: true } },
  configTemplate: { select: { productId: true } },
  paramSpec: { select: { productId: true } },
} as const satisfies Prisma.ProductSelect;

type SinglePriceRow = Prisma.ProductGetPayload<{ select: typeof SINGLE_PRICE_SELECT }>;
export interface SinglePrice {
  price: Prisma.Decimal;
  currency: string;
}

const none = (stock: number | null): boolean => stock !== null && stock <= 0;

/**
 * What one public product costs on its own, or null when no fixed price can be claimed: never sold (display-only), an importer's
 * estimate, configurable, made to measure, or free. The lowest price it is offered at counts: `priceDelta` may be negative, and the
 * product page offers the base price ("Standart") next to the variants, so neither may be passed over in a saving claim.
 */
export function singlePrice(product: SinglePriceRow): SinglePrice | null {
  if (isDisplayOnly(product) || isPriceIndicative(product.vendor) || product.configTemplate || product.paramSpec) return null;
  const offered = product.variants.filter((v) => v.available && !none(v.stock)).map((v) => product.price.plus(v.priceDelta));
  const price = Prisma.Decimal.min(product.price, ...offered);
  return price.gt(0) ? { price, currency: product.currency } : null;
}

/** `pieces` holds one entry per membership row; null = that piece has no single price, so nothing can be claimed for the set. */
export function setOffer(set: SinglePrice | null, pieces: readonly (SinglePrice | null)[]): SetOffer | null {
  if (!set || pieces.length === 0) return null;
  let partsTotal = new Prisma.Decimal(0);
  for (const piece of pieces) {
    if (!piece || piece.currency !== set.currency) return null;
    partsTotal = partsTotal.plus(piece.price);
  }
  const saving = partsTotal.minus(set.price);
  if (!saving.gt(0)) return null;
  const percent = saving.times(100).div(partsTotal).floor().toNumber();
  return { partsTotal: partsTotal.toNumber(), saving: saving.toNumber(), savingPercent: percent >= 1 ? percent : null };
}

/** How a listing counts as a piece of a set: its single price, sold out, or null when no fixed price can be claimed. */
export type SetPiecePrice = number | 'SOLD_OUT' | null;

/**
 * A piece that cannot be bought singly now carries no saving. Stock is kept per variant when there are variants (as `selectionPrice`
 * reads it) and on the product otherwise; an untracked stock (null) is not sold out.
 */
export function isSoldOut(product: Pick<SinglePriceRow, 'stock' | 'variants'>): boolean {
  return product.variants.length > 0 ? !product.variants.some((v) => v.available && !none(v.stock)) : none(product.stock);
}

type SetOfferDb = Pick<Prisma.TransactionClient, 'product'>;

/** The public products among `ids`; a hidden one is absent. One query. */
async function publicPieces(db: SetOfferDb, ids: readonly string[]): Promise<Map<string, SinglePriceRow>> {
  if (ids.length === 0) return new Map();
  const rows = await db.product.findMany({ where: { id: { in: [...new Set(ids)] }, ...publicProductInput() }, select: SINGLE_PRICE_SELECT });
  return new Map(rows.map((row) => [row.id, row]));
}

const piecePrice = (row: SinglePriceRow | undefined): SinglePrice | null => (row && !isSoldOut(row) ? singlePrice(row) : null);

/** What each of `ids` counts for as a piece of a set, for the vendor form: every id is answered. One query. */
export async function setPiecePrices(db: SetOfferDb, ids: readonly string[]): Promise<Map<string, SetPiecePrice>> {
  const rows = await publicPieces(db, ids);
  return new Map(ids.map((id) => {
    const row = rows.get(id);
    const single = row ? singlePrice(row) : null;
    return [id, single && isSoldOut(row!) ? 'SOLD_OUT' : (single?.price.toNumber() ?? null)];
  }));
}

/** The offers of the sets among `setIds`, by set id; a set without a saving is absent. Two queries for any number of sets. */
export async function setOffers(db: SetOfferDb, setIds: readonly string[]): Promise<Map<string, SetOffer>> {
  if (setIds.length === 0) return new Map();
  const sets = await db.product.findMany({
    where: { id: { in: [...new Set(setIds)] }, isBundle: true, ...publicProductInput() },
    select: { ...SINGLE_PRICE_SELECT, bundleMembers: { select: { memberProductId: true } } },
  });
  const pieces = await publicPieces(db, sets.flatMap((set) => set.bundleMembers.map((m) => m.memberProductId)));
  return new Map(sets.flatMap((set) => {
    // A set with options of its own has no single price to compare with (§5.2 refuses it at checkout too).
    const offer = set.variants.length > 0 ? null : setOffer(singlePrice(set), set.bundleMembers.map((m) => piecePrice(pieces.get(m.memberProductId))));
    return offer ? [[set.id, offer] as const] : [];
  }));
}
