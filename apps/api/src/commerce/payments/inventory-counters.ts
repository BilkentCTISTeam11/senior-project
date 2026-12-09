import { ConflictException } from '@nestjs/common';
import { type Prisma } from '../../generated/prisma/client';

type Counter = { id: string; reserved: number };

/** These fields are intentionally hidden from Prisma's default catalog response shapes. */
export async function readInventoryReservations(db: Pick<Prisma.TransactionClient, '$queryRaw'>, productIds: string[]) {
  const products = new Map<string, number>();
  const variants = new Map<string, number>();
  if (productIds.length) {
    const counts = await db.$queryRaw<(Counter & { variant: boolean })[]>`
      SELECT id, commerce_reserved_stock AS reserved, false AS variant
      FROM products WHERE id = ANY(${productIds}::text[]) AND commerce_reserved_stock > 0
      UNION ALL
      SELECT id, commerce_reserved_stock AS reserved, true AS variant
      FROM product_variants WHERE product_id = ANY(${productIds}::text[]) AND commerce_reserved_stock > 0
    `;
    for (const { id, reserved, variant } of counts) (variant ? variants : products).set(id, reserved);
  }
  return { products, variants };
}

export async function changeReservedInventory(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  line: { productId: string; variantId: string | null; quantity: number },
  direction: 1 | -1,
) {
  const by = direction * line.quantity;
  const changed = line.variantId
    ? await tx.$executeRaw`
        UPDATE product_variants SET commerce_reserved_stock = commerce_reserved_stock + ${by}::integer
        WHERE id = ${line.variantId} AND product_id = ${line.productId}
      `
    : await tx.$executeRaw`
        UPDATE products SET commerce_reserved_stock = commerce_reserved_stock + ${by}::integer
        WHERE id = ${line.productId}
      `;
  if (changed !== 1) throw new ConflictException({ code: 'COMMERCE_INVENTORY_CHANGED' });
}
