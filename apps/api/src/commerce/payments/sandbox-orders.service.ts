import { randomUUID } from 'node:crypto';
import { checkoutConsentMatches } from '../made-to-order';
import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { type CommercePaymentAttempt, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { newPayment, type ProviderResult } from './marketplace-provider';
import { type CheckoutBilling, type VendorEnrollment } from './payment-input';
import { CommercePaymentReservations } from './payment-reservations';
import { MARKETPLACE_PAYMENT, type MarketplaceRuntime } from './payment-runtime';
import { vendorCanReadCommerce } from '../panel-access';

@Injectable()
export class SandboxOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reservations: CommercePaymentReservations,
    @Inject(MARKETPLACE_PAYMENT) private readonly payment: MarketplaceRuntime | null,
  ) {}

  get checkoutReady() {
    return this.payment?.checkoutReady === true;
  }

  private runtime(checkout = false) {
    if (!this.payment || (checkout && !this.payment.checkoutReady)) {
      throw new ServiceUnavailableException({ code: 'COMMERCE_SANDBOX_UNAVAILABLE' });
    }
    return this.payment;
  }

  private async approvedStore(vendorId: string) {
    const vendor = await this.prisma.vendorProfile.findUnique({ where: { id: vendorId }, select: { status: true, slug: true } });
    if (vendor?.status !== 'APPROVED' || !vendorCanReadCommerce(vendor.status, vendor.slug)) {
      throw new ForbiddenException({ code: 'COMMERCE_VENDOR_UNAVAILABLE' });
    }
  }

  async enrollment(vendorId: string) {
    const { accountId } = this.runtime();
    await this.approvedStore(vendorId);
    const enrollment = await this.prisma.commerceSubmerchant.findUnique({
      where: { vendorId_accountId: { vendorId, accountId } }, select: { legalType: true, state: true },
    });
    return enrollment ?? { legalType: null, state: 'NOT_STARTED' as const };
  }

  async enroll(vendorId: string, details: VendorEnrollment) {
    const runtime = this.runtime();
    const { accountId, provider } = runtime;
    await this.approvedStore(vendorId);
    const identity = { vendorId_accountId: { vendorId, accountId } };
    const inserted = await this.prisma.commerceSubmerchant.createMany({
      data: [{ vendorId, accountId, externalId: vendorId, conversationId: randomUUID(), legalType: details.type }],
      skipDuplicates: true,
    });
    const row = await this.prisma.commerceSubmerchant.findUniqueOrThrow({ where: identity });
    if (row.legalType !== details.type) throw new ConflictException({ code: 'COMMERCE_SUBMERCHANT_TYPE_LOCKED' });
    if (!inserted.count) return this.lookupEnrollment(runtime, row);
    const reference = { conversationId: row.conversationId, externalId: row.externalId };
    const result = await provider.createSubmerchant({ ...details, ...reference }).catch(() => null);
    await this.saveEnrollmentResult(runtime, vendorId, result);
    if (result?.kind !== 'ok') {
      await this.prisma.commerceSubmerchant.updateMany({
        where: { vendorId, accountId, state: 'SUBMITTING' }, data: { state: 'RECONCILING' },
      });
    }
    return this.enrollment(vendorId);
  }

  async recheckEnrollment(vendorId: string) {
    const runtime = this.runtime();
    await this.approvedStore(vendorId);
    const row = await this.prisma.commerceSubmerchant.findUnique({ where: { vendorId_accountId: { vendorId, accountId: runtime.accountId } } });
    return row ? this.lookupEnrollment(runtime, row) : { state: 'NOT_STARTED' as const, legalType: null };
  }

  private async lookupEnrollment(runtime: MarketplaceRuntime, row: { vendorId: string; state: 'SUBMITTING' | 'RECONCILING' | 'ACTIVE'; legalType: string; conversationId: string; externalId: string }) {
    const { vendorId, state, legalType, conversationId, externalId } = row;
    if (state === 'ACTIVE') return { state, legalType };
    // Once creation may have been sent, only lookup is safe.
    const result = await runtime.provider.retrieveSubmerchant({ conversationId, externalId }).catch(() => null);
    await this.saveEnrollmentResult(runtime, vendorId, result);
    return this.enrollment(vendorId);
  }

  private async saveEnrollmentResult({ accountId, vault }: MarketplaceRuntime, vendorId: string, result: ProviderResult<{ submerchantKey: string }> | null) {
    if (result?.kind === 'ok') {
      await this.prisma.commerceSubmerchant.updateMany({
        where: { vendorId, accountId, state: { not: 'ACTIVE' } },
        data: { state: 'ACTIVE', providerKey: vault.seal(['submerchant', accountId, vendorId], result.value.submerchantKey) },
      });
    }
  }

  private async ownedCheckout(checkoutId: string, buyerId: string) {
    const checkout = await this.prisma.commerceCheckout.findFirst({
      where: { id: checkoutId, buyerId },
      select: { id: true, orders: { select: { vendorId: true, state: true, lines: { orderBy: { id: 'asc' }, select: {
        id: true, productName: true, categoryId: true, commissionMinor: true, subtotalMinor: true,
      } } }, orderBy: { id: 'asc' } } },
    });
    if (!checkout) throw new NotFoundException('Checkout not found.');
    return checkout;
  }

  async paymentState(checkoutId: string, buyerId: string) {
    const checkout = await this.ownedCheckout(checkoutId, buyerId);
    const attempt = await this.prisma.commercePaymentAttempt.findFirst({ where: { checkoutId, checkout: { buyerId } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { state: true, accountId: true, providerPaymentId: true, reconcileIssue: true },
    });
    const state = attempt ? this.visibleState(attempt) : 'NOT_STARTED' as const;
    return { state, canStart: this.checkoutReady && (state === 'NOT_STARTED' || state === 'NO_CHARGE')
      && checkout.orders.length > 0 && checkout.orders.every((order) => order.state === 'CREATED'),
    canResume: this.checkoutReady && attempt?.accountId === this.payment?.accountId && state === 'AWAITING_BUYER'
      && await this.checkoutFulfillmentMatches(checkoutId) };
  }

  async cancelPreparation(checkoutId: string, buyerId: string) {
    await this.ownedCheckout(checkoutId, buyerId);
    const attempt = await this.prisma.commercePaymentAttempt.findFirst({ where: { checkoutId, checkout: { buyerId }, state: 'INITIALIZING' },
      select: { id: true, accountId: true },
    });
    if (attempt) await this.reservations.cancelBeforeDispatch(attempt.id, attempt.accountId);
    return this.paymentState(checkoutId, buyerId);
  }

  async status(checkoutId: string, buyerId: string) {
    const { accountId } = this.runtime();
    const attempt = await this.prisma.commercePaymentAttempt.findFirst({
      where: { checkoutId, accountId, checkout: { buyerId } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    if (attempt) return this.statusResponse(attempt);
    const checkout = await this.prisma.commerceCheckout.findFirst({ where: { id: checkoutId, buyerId }, select: { id: true } });
    if (!checkout) throw new NotFoundException('Checkout not found.');
    return { state: 'NOT_STARTED' as const, hostedUrl: null };
  }

  private async dispatchedAttempt(id: string, accountId: string, buyerId: string) {
    const attempt = await this.prisma.commercePaymentAttempt.findFirst({ where: { id, accountId, checkout: { buyerId } } });
    if (!attempt) throw new NotFoundException('Checkout not found.');
    return this.statusResponse(attempt);
  }

  private visibleState(attempt: Pick<CommercePaymentAttempt, 'state' | 'providerPaymentId' | 'reconcileIssue'>) {
    if (attempt.state === 'NO_CHARGE' && attempt.reconcileIssue === 'refund-confirmed') return 'COMPENSATED';
    if (attempt.state === 'NO_CHARGE' && attempt.providerPaymentId) return 'RECONCILING';
    return attempt.state;
  }

  private async checkoutFulfillmentMatches(checkoutId: string) {
    const checkout = await this.prisma.commerceCheckout.findUnique({
      where: { id: checkoutId },
      select: {
        madeToOrderConsentVersion: true, madeToOrderConsentedAt: true,
        orders: { select: { vendorId: true, lines: { select: { productId: true, fulfillmentMode: true } } } },
      },
    });
    if (!checkout) return false;
    const lines = checkout.orders.flatMap(({ lines, vendorId }) => lines.map((line) => ({ ...line, vendorId })));
    if (!lines.length || !checkoutConsentMatches(lines, checkout)) return false;
    const approvals = await this.prisma.commerceApproval.findMany({
      where: { productId: { in: lines.map(({ productId }) => productId) } },
      select: { productId: true, vendorId: true, fulfillmentMode: true },
    });
    const byProduct = new Map(approvals.map((approval) => [approval.productId, approval]));
    return lines.every((line) => {
      const approval = byProduct.get(line.productId);
      return approval?.vendorId === line.vendorId && approval?.fulfillmentMode === line.fulfillmentMode;
    });
  }

  private async statusResponse(attempt: Pick<CommercePaymentAttempt, 'id' | 'checkoutId' | 'state' | 'hostedPayload' | 'providerPaymentId' | 'reconcileIssue'>) {
    const { vault, accountId, checkoutReady } = this.runtime();
    if (checkoutReady && attempt.state === 'AWAITING_BUYER' && attempt.hostedPayload
      && await this.checkoutFulfillmentMatches(attempt.checkoutId)) {
      try {
        const data = JSON.parse(vault.open(['checkout', accountId, attempt.id], attempt.hostedPayload)) as { hostedUrl: string };
        return { state: attempt.state, hostedUrl: data.hostedUrl };
      } catch {
        throw new ServiceUnavailableException({ code: 'COMMERCE_PAYMENT_STATUS_UNAVAILABLE' });
      }
    }
    return { state: this.visibleState(attempt), hostedUrl: null };
  }

  async initialize(checkoutId: string, buyerId: string, key: string, billing: CheckoutBilling, ip: string) {
    const { accountId, provider, vault } = this.runtime(true);
    const checkout = await this.ownedCheckout(checkoutId, buyerId);
    const fingerprint = vault.digest('checkout', accountId, JSON.stringify([checkoutId, billing]));
    const previous = await this.prisma.commercePaymentAttempt.findUnique({
      where: { checkoutId_idempotencyKey: { checkoutId, idempotencyKey: key } },
    });
    if (previous && (previous.accountId !== accountId || previous.fingerprint !== fingerprint)) {
      throw new ConflictException({ code: 'COMMERCE_IDEMPOTENCY_CONFLICT' });
    }
    if (previous && previous.state !== 'INITIALIZING') return this.statusResponse(previous);

    const vendorIds = [...new Set(checkout.orders.flatMap(({ vendorId }) => vendorId ? [vendorId] : []))];
    const [merchants, buyer, categories] = await Promise.all([
      this.prisma.commerceSubmerchant.findMany({ where: { accountId, vendorId: { in: vendorIds }, state: 'ACTIVE' } }),
      this.prisma.user.findUnique({ where: { id: buyerId }, select: { email: true } }),
      this.prisma.category.findMany({
        where: { id: { in: [...new Set(checkout.orders.flatMap((order) => order.lines.map(({ categoryId }) => categoryId)))] } },
        select: { id: true, name: true },
      }),
    ]);
    if (!buyer || !vendorIds.length || merchants.length !== vendorIds.length || checkout.orders.some(({ vendorId }) => !vendorId)) {
      throw new ConflictException({ code: 'COMMERCE_SUBMERCHANT_UNAVAILABLE' });
    }

    const keys = new Map<string, string>();
    try {
      for (const merchant of merchants) {
        keys.set(merchant.vendorId, vault.open(['submerchant', accountId, merchant.vendorId], merchant.providerKey!));
      }
    } catch {
      throw new ServiceUnavailableException({ code: 'COMMERCE_SUBMERCHANT_UNAVAILABLE' });
    }
    const labels = new Map(categories.map(({ id, name }) => [id, name]));
    const items = checkout.orders.flatMap((order) => order.lines.map((line) => ({
      id: line.id, name: line.productName, category: labels.get(line.categoryId) ?? 'Renoda',
      grossMinor: line.subtotalMinor, sellerMinor: line.subtotalMinor - (line.commissionMinor ?? 0n),
      submerchantKey: keys.get(order.vendorId!)!,
    })));
    const input = {
      basketId: checkoutId,
      grossMinor: items.reduce((total, item) => item.grossMinor + total, 0n), items,
      ...billing, buyer: { ...billing.buyer, id: buyerId, email: buyer.email, ip },
    };
    if (!newPayment.safeParse({ ...input, conversationId: checkoutId }).success) {
      throw new ConflictException({ code: 'COMMERCE_PAYMENT_INPUT_UNAVAILABLE' });
    }
    const attempt = await this.reservations.prepare({ checkoutId, buyerId, accountId, idempotencyKey: key, fingerprint });
    if (!(await this.reservations.claimDispatch(attempt.id, accountId))) {
      await this.reservations.cancelBeforeDispatch(attempt.id, accountId);
      return this.dispatchedAttempt(attempt.id, accountId, buyerId);
    }

    const result = await provider.initialize({ ...input, conversationId: attempt.conversationId }).catch(() => null);
    const where = { id: attempt.id, accountId, state: 'DISPATCHING' } as const;
    if (result?.kind === 'ok') {
      try {
        await this.prisma.commercePaymentAttempt.updateMany({
          where, data: {
            state: 'AWAITING_BUYER',
            hostedPayload: vault.seal(['checkout', accountId, attempt.id], JSON.stringify(result.value)),
            tokenDigest: vault.digest('token', accountId, result.value.token),
          },
        });
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
        // A returned token already in use must never be exposed on a second checkout.
        await this.prisma.commercePaymentAttempt.updateMany({ where, data: { state: 'RECONCILING' } });
      }
    } else if (result?.kind === 'rejected') {
      // This result can only come from a local adapter validation, before any request was sent.
      await this.reservations.releaseVerifiedNoCharge(attempt.id, accountId);
    } else {
      await this.prisma.commercePaymentAttempt.updateMany({ where, data: { state: 'RECONCILING' } });
    }
    return this.dispatchedAttempt(attempt.id, accountId, buyerId);
  }

  /** A browser-supplied token can only request reconciliation for an existing attempt. */
  async recordHostedReturn(token: string) {
    if (!this.payment) return;
    const { accountId, vault } = this.payment;
    await this.prisma.$executeRaw`
      UPDATE commerce_payment_attempts SET state = 'RECONCILING', reconcile_wake_version = reconcile_wake_version + 1,
        updated_at = statement_timestamp() AT TIME ZONE 'UTC', reconcile_after = statement_timestamp() AT TIME ZONE 'UTC'
      WHERE account_id = ${accountId} AND token_digest = ${vault.digest('token', accountId, token)}
        AND state = 'AWAITING_BUYER' AND reconcile_after IS NOT NULL
    `;
  }
}
