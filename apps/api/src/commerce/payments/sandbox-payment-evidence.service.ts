import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { type CommercePaymentAttemptState } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { token } from './iyzico-wire';
import { type ProviderResult } from './marketplace-provider';
import { type ExpectedPaymentLine, type HeldPaymentEvidence, type PaymentEvidence, verifyPaymentEvidence } from './payment-evidence';
import { MARKETPLACE_PAYMENT, type MarketplaceRuntime } from './payment-runtime';

const hostedToken = z.object({ token });
export const reconcilableStates: CommercePaymentAttemptState[] = ['DISPATCHING', 'AWAITING_BUYER', 'RECONCILING'];
type EvidenceUnavailable = Exclude<PaymentEvidence, { kind: 'verified-hold' }>
  | { kind: 'pending'; reason: 'attempt-unavailable' | 'missing-token' }
  | { kind: 'review'; reason: 'invalid-token-record' | 'ambiguous-token' | 'missing-seller-record' | 'invalid-checkout-record' | 'provider-signature' };

export type SandboxPaymentEvidence = EvidenceUnavailable | {
  kind: 'verified-hold';
  value: HeldPaymentEvidence;
  accountId: string;
  attemptId: string;
  checkoutId: string;
  conversationId: string;
  tokenDigest: string;
  tokenSource: 'hosted' | 'notification';
};

type AttemptReference = { id: string; conversationId: string; hostedPayload: string | null; tokenDigest: string | null };
type TokenEvidence = EvidenceUnavailable | { kind: 'token'; value: string; digest: string; source: 'hosted' | 'notification' };

function unavailableProviderEvidence(result: Exclude<ProviderResult<unknown>, { kind: 'ok' }> | null): EvidenceUnavailable {
  if (result?.kind === 'unresolved' && result.reason === 'signature') return { kind: 'review', reason: 'provider-signature' };
  if (result?.kind === 'unresolved' && result.reason === 'correlation') return { kind: 'review', reason: 'correlation' };
  return { kind: 'pending', reason: 'provider-pending' };
}

@Injectable()
export class SandboxPaymentEvidenceService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(MARKETPLACE_PAYMENT) private readonly payment: MarketplaceRuntime | null,
  ) {}

  async verify(attemptId: string): Promise<SandboxPaymentEvidence> {
    if (!this.payment) return { kind: 'pending', reason: 'attempt-unavailable' };
    const { accountId, provider, vault } = this.payment;
    const attemptScope = { id: attemptId, accountId, state: { in: reconcilableStates } };
    const attempt = await this.prisma.commercePaymentAttempt.findFirst({
      where: attemptScope,
      select: {
        id: true, checkoutId: true, conversationId: true, hostedPayload: true, tokenDigest: true,
        checkout: { select: { orders: { select: {
          vendorId: true, subtotalMinor: true, lines: { select: { id: true, subtotalMinor: true, commissionMinor: true } },
        } } } },
      },
    });
    if (!attempt) return { kind: 'pending', reason: 'attempt-unavailable' };
    const { checkoutId, conversationId } = attempt;
    const orders = attempt.checkout.orders;
    if (!orders.length || orders.some((order) => !order.lines.length ||
      order.subtotalMinor !== order.lines.reduce((total, line) => total + line.subtotalMinor, 0n))) {
      return { kind: 'review', reason: 'invalid-checkout-record' };
    }
    if (orders.some((order) => !order.vendorId)) return { kind: 'review', reason: 'missing-seller-record' };
    const vendorIds = [...new Set(orders.map((order) => order.vendorId!))];
    const merchants = await this.prisma.commerceSubmerchant.findMany({
      where: { accountId, state: 'ACTIVE', vendorId: { in: vendorIds } }, select: { vendorId: true, providerKey: true },
    });
    const keys = new Map<string, string>();
    try {
      for (const { vendorId, providerKey } of merchants) {
        if (providerKey) keys.set(vendorId, vault.open(['submerchant', accountId, vendorId], providerKey));
      }
    } catch {
      return { kind: 'review', reason: 'missing-seller-record' };
    }
    if (keys.size !== vendorIds.length) return { kind: 'review', reason: 'missing-seller-record' };

    const lines: ExpectedPaymentLine[] = [];
    for (const order of orders) {
      for (const line of order.lines) {
        const { subtotalMinor, commissionMinor } = line;
        if (commissionMinor === null || commissionMinor < 0n || commissionMinor >= subtotalMinor) {
          return { kind: 'review', reason: 'invalid-checkout-record' };
        }
        lines.push({ orderLineId: line.id, vendorId: order.vendorId!, grossMinor: subtotalMinor,
          sellerMinor: subtotalMinor - commissionMinor, submerchantKey: keys.get(order.vendorId!)! });
      }
    }
    const correlatedToken = await this.readToken(this.payment, attempt);
    if (correlatedToken.kind !== 'token') return correlatedToken;
    const retrieved = await provider.retrieve({ conversationId, basketId: checkoutId, token: correlatedToken.value }).catch(() => null);
    if (retrieved?.kind !== 'ok') return unavailableProviderEvidence(retrieved);
    const { paymentId } = retrieved.value;
    if (correlatedToken.source === 'notification' && !await this.prisma.commercePaymentNotification.findFirst({
      where: { accountId, conversationId, tokenDigest: correlatedToken.digest, paymentId }, select: { eventKey: true },
    })) return { kind: 'review', reason: 'correlation' };

    const reported = await provider.report({ conversationId, paymentId }).catch(() => null);
    if (reported?.kind !== 'ok') return unavailableProviderEvidence(reported);
    const expected = { checkoutId, lines, grossMinor: orders.reduce((total, order) => total + order.subtotalMinor, 0n) };
    const evidence = verifyPaymentEvidence(expected, retrieved.value, reported.value);
    if (evidence.kind !== 'verified-hold') return evidence;
    const current = await this.prisma.commercePaymentAttempt.findFirst({
      where: attemptScope, select: { id: true, conversationId: true, hostedPayload: true, tokenDigest: true },
    });
    if (!current) return { kind: 'pending', reason: 'attempt-unavailable' };
    if (current.hostedPayload !== attempt.hostedPayload || current.tokenDigest !== attempt.tokenDigest) {
      if (!current.hostedPayload || !current.tokenDigest) return { kind: 'review', reason: 'invalid-token-record' };
      const published = await this.readToken(this.payment, current);
      if (published.kind !== 'token') return published;
      if (published.digest !== correlatedToken.digest) return { kind: 'review', reason: 'correlation' };
    }
    if (correlatedToken.source === 'notification') {
      // A new signed token can arrive while Retrieve or Reporting is in flight.
      const digests = await this.notificationDigests(accountId, conversationId);
      if (!digests.length) return { kind: 'pending', reason: 'missing-token' };
      if (digests.length !== 1 || digests[0]!.tokenDigest !== correlatedToken.digest) {
        return { kind: 'review', reason: 'ambiguous-token' };
      }
    }
    return { ...evidence, accountId, attemptId, checkoutId, conversationId, tokenDigest: correlatedToken.digest, tokenSource: correlatedToken.source };
  }

  private notificationDigests(accountId: string, conversationId: string) {
    return this.prisma.commercePaymentNotification.groupBy({
      by: ['tokenDigest'], where: { accountId, conversationId }, orderBy: { tokenDigest: 'asc' }, take: 2,
    });
  }

  private async readToken({ accountId, vault }: MarketplaceRuntime, attempt: AttemptReference): Promise<TokenEvidence> {
    const { id, conversationId, hostedPayload, tokenDigest } = attempt;
    if (hostedPayload !== null || tokenDigest !== null) {
      if (!hostedPayload || !tokenDigest) return { kind: 'review', reason: 'invalid-token-record' };
      try {
        const value = hostedToken.parse(JSON.parse(vault.open(['checkout', accountId, id], hostedPayload))).token;
        if (vault.digest('token', accountId, value) === tokenDigest) {
          return { kind: 'token', value, digest: tokenDigest, source: 'hosted' };
        }
      } catch {
        return { kind: 'review', reason: 'invalid-token-record' };
      }
      return { kind: 'review', reason: 'invalid-token-record' };
    }

    const where = { accountId, conversationId };
    const digests = await this.notificationDigests(accountId, conversationId);
    if (!digests.length) return { kind: 'pending', reason: 'missing-token' };
    if (digests.length > 1) return { kind: 'review', reason: 'ambiguous-token' };
    const digest = digests[0]!.tokenDigest;
    const event = await this.prisma.commercePaymentNotification.findFirst({
      where: { ...where, tokenDigest: digest }, select: { eventKey: true, sealedToken: true },
    });
    if (!event) return { kind: 'pending', reason: 'missing-token' };
    try {
      const value = token.parse(vault.open(['notification', accountId, event.eventKey], event.sealedToken));
      if (vault.digest('token', accountId, value) === digest) return { kind: 'token', value, digest, source: 'notification' };
    } catch {
      return { kind: 'review', reason: 'invalid-token-record' };
    }
    return { kind: 'review', reason: 'invalid-token-record' };
  }
}
