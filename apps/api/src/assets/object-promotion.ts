import type { Prisma } from '../generated/prisma/client';

/** Caller holds this product lock until commit, before locking any asset/request row. */
export async function lockObjectProduct(tx: Prisma.TransactionClient, productId: string): Promise<boolean> {
  const [product] = await tx.$queryRaw<{ kind: string }[]>`
    SELECT kind FROM products WHERE id = ${productId} FOR UPDATE`;
  return product?.kind === 'OBJECT';
}

export class PromotionTargetError extends Error {
  constructor() { super('Promotion target tuple no longer exists'); }
}

/** Eligibility and the target lock belong to the caller; all writes use its transaction. */
export async function setCurrent(tx: Prisma.TransactionClient, productId: string, assetId: string): Promise<void> {
  await tx.asset3D.updateMany({ where: { productId, id: { not: assetId } }, data: { isCurrent: false } });
  const target = await tx.asset3D.updateMany({ where: { id: assetId, productId }, data: { isCurrent: true } });
  if (target.count !== 1) throw new PromotionTargetError();
}
