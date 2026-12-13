import { ConflictException } from '@nestjs/common';
import { type Prisma } from '../../generated/prisma/client';

type Counter = { id: string; reserved: number };
type InventoryLine = { productId: string; variantId: string | null; quantity: number };

export function inventoryOrder(a: InventoryLine, b: InventoryLine) {
  const left = a.productId + ':' + (a.variantId ?? '');
  const right = b.productId + ':' + (b.variantId ?? '');
  return left < right ? -1 : left > right ? 1 : 0;
}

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
  line: InventoryLine,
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

export async function consumeReservedInventory(tx: Pick<Prisma.TransactionClient, '$executeRaw'>, { productId, variantId, quantity }: InventoryLine) {
  const changed = variantId
    ? await tx.$executeRaw`
        UPDATE product_variants SET stock = stock - ${quantity}::integer,
          commerce_reserved_stock = commerce_reserved_stock - ${quantity}::integer,
          available = available AND stock > ${quantity}::integer
        WHERE id = ${variantId} AND product_id = ${productId}
          AND stock >= ${quantity}::integer AND commerce_reserved_stock >= ${quantity}::integer
      `
    : await tx.$executeRaw`
        UPDATE products SET stock = stock - ${quantity}::integer,
          commerce_reserved_stock = commerce_reserved_stock - ${quantity}::integer,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ${productId} AND stock >= ${quantity}::integer AND commerce_reserved_stock >= ${quantity}::integer
      `;
  if (changed !== 1) throw new ConflictException({ code: 'COMMERCE_INVENTORY_CHANGED' });
}
