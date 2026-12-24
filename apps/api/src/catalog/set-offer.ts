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
  variants: { select: { priceDelta: true, available: true } },
  configTemplate: { select: { productId: true } },
  paramSpec: { select: { productId: true } },
} as const satisfies Prisma.ProductSelect;

type SinglePriceRow = Prisma.ProductGetPayload<{ select: typeof SINGLE_PRICE_SELECT }>;
export interface SinglePrice {
  price: Prisma.Decimal;
  currency: string;
}

/**
 * What one public product costs on its own, or null when no fixed price can be claimed: never sold (display-only), an importer's
 * estimate, configurable, made to measure, or free. The lowest price it is offered at counts: `priceDelta` may be negative, and the
 * product page offers the base price ("Standart") next to the variants, so neither may be passed over in a saving claim.
 */
export function singlePrice(product: SinglePriceRow): SinglePrice | null {
  if (isDisplayOnly(product) || isPriceIndicative(product.vendor) || product.configTemplate || product.paramSpec) return null;
  const offered = product.variants.filter((v) => v.available).map((v) => product.price.plus(v.priceDelta));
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

type SetOfferDb = Pick<Prisma.TransactionClient, 'product'>;

/** The single price of each public product of `ids`; an id that is hidden or has no fixed price is absent. One query. */
export async function singlePrices(db: SetOfferDb, ids: readonly string[]): Promise<Map<string, SinglePrice>> {
  if (ids.length === 0) return new Map();
  const rows = await db.product.findMany({ where: { id: { in: [...new Set(ids)] }, ...publicProductInput() }, select: SINGLE_PRICE_SELECT });
  return new Map(rows.flatMap((row) => {
    const price = singlePrice(row);
    return price ? [[row.id, price] as const] : [];
  }));
}

/** The offers of the sets among `setIds`, by set id; a set without a saving is absent. Two queries for any number of sets. */
export async function setOffers(db: SetOfferDb, setIds: readonly string[]): Promise<Map<string, SetOffer>> {
  if (setIds.length === 0) return new Map();
  const sets = await db.product.findMany({
    where: { id: { in: [...new Set(setIds)] }, isBundle: true, ...publicProductInput() },
    select: { ...SINGLE_PRICE_SELECT, bundleMembers: { select: { memberProductId: true } } },
  });
  const pieces = await singlePrices(db, sets.flatMap((set) => set.bundleMembers.map((m) => m.memberProductId)));
  return new Map(sets.flatMap((set) => {
    // A set with options of its own has no single price to compare with (§5.2 refuses it at checkout too).
    const offer = set.variants.length > 0 ? null : setOffer(singlePrice(set), set.bundleMembers.map((m) => pieces.get(m.memberProductId) ?? null));
    return offer ? [[set.id, offer] as const] : [];
  }));
}
