import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type CommerceOrderEvent, type Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { BUYER_CONFIRMED_FROM_DELIVERY, BUYER_CONFIRMED_FROM_SHIPMENT, BUYER_REPORTED_RECEIPT,
  VERIFIED_CARRIER_DELIVERY_REASON, VERIFIED_DELIVERY_TIMEOUT } from '../order-state';
import { vendorCanReadCommerce } from '../panel-access';
import { type MarketplaceRuntime } from './payment-runtime';
import { paymentTransaction } from './payment-transactions';

type SellerAccount = Pick<MarketplaceRuntime, 'accountId' | 'vault'>;
type Event = Pick<CommerceOrderEvent, 'state' | 'source' | 'reason' | 'createdAt'>;

function trustedConfirmation(shippedAt: Date, delivered: Event | undefined, confirmed: Event | undefined) {
  if (!delivered || delivered.state !== 'DELIVERED' || !confirmed || confirmed.state !== 'CONFIRMED' ||
    delivered.createdAt < shippedAt || confirmed.createdAt < delivered.createdAt) return false;
  if (confirmed.source === 'BUYER') {
    return confirmed.reason === BUYER_CONFIRMED_FROM_DELIVERY || (confirmed.reason === BUYER_CONFIRMED_FROM_SHIPMENT &&
      delivered.source === 'BUYER' && delivered.reason === BUYER_REPORTED_RECEIPT);
  }
  return confirmed.source === 'SYSTEM' && confirmed.reason === VERIFIED_DELIVERY_TIMEOUT &&
    delivered.source === 'PROVIDER' && delivered.reason === VERIFIED_CARRIER_DELIVERY_REASON;
}

export async function lockPayoutSeller(tx: Prisma.TransactionClient, vendorId: string, { accountId, vault }: SellerAccount) {
  const [vendor] = await tx.$queryRaw<{ slug: string }[]>`
    SELECT slug FROM vendor_profiles WHERE id = ${vendorId} AND status = 'APPROVED' FOR SHARE
  `;
  if (!vendor || !vendorCanReadCommerce('APPROVED', vendor.slug)) return null;
  const [merchant] = await tx.$queryRaw<{ providerKey: string | null }[]>`
    SELECT provider_key AS "providerKey" FROM commerce_submerchants
    WHERE vendor_id = ${vendorId} AND account_id = ${accountId} AND state = 'ACTIVE' FOR SHARE
  `;
  if (!merchant?.providerKey) return null;
  try {
    return vault.sellerDigest(accountId, vendorId, vault.open(['submerchant', accountId, vendorId], merchant.providerKey));
  } catch {
    return null;
  }
}

@Injectable()
export class PayoutPreparationService {
  constructor(private readonly prisma: PrismaService) {}

  async prepare(orderId: string, account: SellerAccount, schedule = false) {
    return paymentTransaction(this.prisma, (tx) => this.book(tx, orderId, account, schedule), true);
  }

  private async book(tx: Prisma.TransactionClient, orderId: string, account: SellerAccount, schedule: boolean) {
    const { accountId } = account;
    const candidate = await tx.commerceOrder.findUnique({ where: { id: orderId }, select: { vendorId: true, checkoutId: true } });
    if (!candidate?.vendorId) return null;
    const { checkoutId, vendorId } = candidate;
    await tx.$queryRaw`SELECT id FROM commerce_checkouts WHERE id = ${checkoutId} FOR UPDATE`;
    const attempts = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM commerce_payment_attempts WHERE checkout_id = ${checkoutId} AND account_id = ${accountId}
        AND state = 'HELD' AND provider_payment_id IS NOT NULL ORDER BY id LIMIT 2 FOR UPDATE
    `;
    if (attempts.length !== 1) return null;
    const attemptId = attempts[0]!.id;
    const sellerDigest = await lockPayoutSeller(tx, vendorId, account);
    if (!sellerDigest) return null;

    const [order] = await tx.$queryRaw<{ revision: number; gross: bigint; commission: bigint | null; net: bigint | null }[]>`
      SELECT state_revision AS revision, subtotal_minor AS gross, commission_minor AS commission, vendor_net_minor AS net
      FROM commerce_orders WHERE id = ${orderId} AND checkout_id = ${checkoutId} AND vendor_id = ${vendorId}
        AND state = 'CONFIRMED' AND currency = 'TRY' FOR UPDATE
    `;
    if (!order || order.commission === null || order.net === null) return null;
    const shipment = await tx.commerceShipment.findUnique({ where: { orderId }, select: { shippedAt: true } });
    if (!shipment) return null;
    const [delivered, confirmed] = await tx.commerceOrderEvent.findMany({
      where: { orderId, sequence: { in: [order.revision - 1, order.revision] } }, orderBy: { sequence: 'asc' },
      select: { state: true, source: true, createdAt: true, reason: true },
    });
    if (!trustedConfirmation(shipment.shippedAt, delivered, confirmed)) return null;
    if (await tx.commerceClaimSettlement.findFirst({ where: { orderId }, select: { claimId: true } }) ||
      await tx.commerceRefundOperation.findFirst({ where: { attemptId, accountId, orderLine: { orderId } }, select: { orderLineId: true } })) {
      return null;
    }
    const lines = await tx.commerceOrderLine.findMany({
      where: { orderId }, orderBy: { id: 'asc' }, select: { id: true, subtotalMinor: true, commissionMinor: true,
        paymentSplit: { select: { attemptId: true, accountId: true, transactionId: true, grossMinor: true, sellerMinor: true, sellerDigest: true } },
      },
    });
    let gross = 0n;
    let commission = 0n;
    const operations = [];
    for (const line of lines) {
      const { paymentSplit: split, subtotalMinor, commissionMinor } = line;
      if (!split || split.attemptId !== attemptId || split.accountId !== accountId || split.sellerDigest !== sellerDigest ||
        commissionMinor === null || commissionMinor < 0n || commissionMinor >= subtotalMinor ||
        split.grossMinor !== subtotalMinor || split.sellerMinor !== subtotalMinor - commissionMinor) return null;
      gross += subtotalMinor;
      commission += commissionMinor;
      operations.push({ orderLineId: line.id, transactionId: split.transactionId, approvalKey: randomUUID(), revocationKey: randomUUID() });
    }
    if (!operations.length || gross !== order.gross || commission !== order.commission || gross - commission !== order.net) return null;
    const owned = await tx.commerceProviderTransaction.count({
      where: { accountId, attemptId, transactionId: { in: operations.map(({ transactionId }) => transactionId) } },
    });
    if (owned !== operations.length) return null;

    const prior = await tx.commercePayoutPlan.findUnique({ where: { orderId }, select: {
      accountId: true, attemptId: true, confirmedRevision: true, processAfter: true, finishedAs: true,
    } });
    const receipt = { orderId, attemptId, confirmedRevision: order.revision };
    if (prior) {
      if (prior.accountId !== accountId || prior.attemptId !== attemptId || prior.confirmedRevision !== order.revision) return null;
      if (schedule && !prior.processAfter && !prior.finishedAs) {
        await tx.commercePayoutPlan.update({ where: { orderId }, data: { processAfter: new Date() } });
      }
      return receipt;
    }
    await tx.commercePayoutPlan.create({ data: { ...receipt, accountId, processAfter: schedule ? new Date() : null } });
    await tx.commercePayoutOperation.createMany({ data: operations.map((item) => ({ ...item, orderId, accountId })) });
    return receipt;
  }
}
