import { Prisma } from '../generated/prisma/client';

/**
 * True when a write failed because another live product of the vendor already uses the stock code. The application
 * checks first (for a friendly message), the unique index `products_vendor_id_sku_live_key` is what holds when two
 * writes race.
 */
export function isSkuConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const target = JSON.stringify(error.meta ?? {}).toLowerCase();
  return target.includes('sku') || target.includes('products_vendor_id_sku_live_key') || error.message.toLowerCase().includes('sku');
}
