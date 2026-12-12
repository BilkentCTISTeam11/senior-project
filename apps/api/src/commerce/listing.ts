import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { assertPurchasable, DISPLAY_ONLY_PRODUCT_SELECT, isPurchasable } from '../catalog/display-only';
import { publicProductInput } from '../catalog/public-where';
import { readInventoryReservations } from './payments/inventory-counters';

const listingSelect = {
  id: true,
  name: true,
  vendorId: true,
  categoryId: true,
  vendor: { select: { slug: true, catalogImportVendor: { select: { id: true } } } },
  ...DISPLAY_ONLY_PRODUCT_SELECT,
  catalogSourceFamily: { select: { id: true } },
  familyMember: { select: { family: { select: { source: { select: { id: true } } } } } },
  images: {
    where: { OR: [{ catalogSourceImage: { isNot: null } }, { catalogSourceTexture: { isNot: null } }] },
    select: { id: true },
    take: 1,
  },
  assets: { where: { catalogSourceModel: { isNot: null } }, select: { id: true }, take: 1 },
  commerceApproval: { select: { vendorId: true, fulfillmentMode: true } },
  configTemplate: { select: { productId: true } },
  modularMappings: { select: { productId: true }, take: 1 },
  paramSpec: { select: { productId: true } },
  kind: true,
  isBundle: true,
  currency: true,
  price: true,
  sku: true,
  stock: true,
  variants: { select: { id: true, name: true, sku: true, stock: true, available: true, priceDelta: true } },
} satisfies Prisma.ProductSelect;

type ListingRow = Prisma.ProductGetPayload<{ select: typeof listingSelect }>;
type Listing = Omit<ListingRow, 'variants'> & {
  reservedStock: number;
  variants: (ListingRow['variants'][number] & { reservedStock: number })[];
};
type ListingDb = Pick<Prisma.TransactionClient, 'product' | '$queryRaw'>;

export async function commerceListings(db: ListingDb, ids: string[]) {
  if (!ids.length) return new Map<string, Listing>();
  const rows = await db.product.findMany({
    where: { id: { in: ids }, ...publicProductInput(true) },
    select: listingSelect,
  });
  const reserved = await readInventoryReservations(db, rows.map(({ id }) => id));
  return new Map(rows.map((listing) => [listing.id, {
    ...listing,
    reservedStock: reserved.products.get(listing.id) ?? 0,
    variants: listing.variants.map((variant) => ({ ...variant, reservedStock: reserved.variants.get(variant.id) ?? 0 })),
  }] as const));
}

function eligible(listing: Listing) {
  return listing.commerceApproval?.vendorId === listing.vendorId
    && listing.vendor.catalogImportVendor === null
    && listing.catalogSourceProduct === null
    && listing.catalogSourceModel === null
    && listing.catalogSourceFamily === null
    && !listing.familyMember?.family.source
    && listing.images.length === 0
    && listing.assets.length === 0
    && listing.kind === 'OBJECT'
    && listing.currency === 'TRY'
    && !listing.isBundle
    && !listing.paramSpec
    && !listing.configTemplate
    && listing.modularMappings.length === 0;
}

function selectionPrice(listing: Listing, selection: string, quantity: number, ownReservation = 0) {
  const fulfillmentMode = listing.commerceApproval?.fulfillmentMode;
  if (!fulfillmentMode) return null;
  const variant = listing.variants.find(({ id }) => id === selection);
  if (listing.variants.length > 0 ? !variant?.available : selection !== '') return null;
  const inventory = variant ?? listing;
  if (inventory.stock === null || inventory.stock - inventory.reservedStock + ownReservation < quantity) return null;
  const price = variant ? listing.price.plus(variant.priceDelta) : listing.price;
  if (!price.gt(0)) return null;
  return {
    vendorId: listing.vendorId,
    productId: listing.id,
    productName: listing.name,
    variantId: variant?.id ?? null,
    variantName: variant?.name ?? null,
    categoryId: listing.categoryId,
    sku: variant?.sku ?? listing.sku,
    quantity,
    fulfillmentMode,
    unitMinor: BigInt(price.mul(100).toFixed(0)),
  };
}

export function lineQuote(listing: Listing | undefined, selection: string, quantity: number, ownReservation = 0) {
  if (!listing || !isPurchasable(listing) || !eligible(listing)) return null;
  return selectionPrice(listing, selection, quantity, ownReservation);
}

export function requireLineQuote(listing: Listing | undefined, selection: string, quantity: number) {
  if (!listing) throw new NotFoundException('Product unavailable.');
  assertPurchasable(listing);
  const quote = eligible(listing) && selectionPrice(listing, selection, quantity);
  if (!quote) throw new ConflictException({ code: 'COMMERCE_ITEM_UNAVAILABLE', message: 'This selection cannot be ordered.' });
  return quote;
}

export async function commerceAvailability(db: ListingDb, id: string) {
  const listing = (await commerceListings(db, [id])).get(id);
  if (!listing || !isPurchasable(listing) || !eligible(listing)) return undefined;
  const commerceVariantIds = listing.variants.filter((variant) => selectionPrice(listing, variant.id, 1)).map((variant) => variant.id);
  if (!commerceVariantIds.length && !selectionPrice(listing, '', 1)) return undefined;
  return { commerceAvailable: true, commerceVariantIds, commerceFulfillmentMode: listing.commerceApproval?.fulfillmentMode };
}
