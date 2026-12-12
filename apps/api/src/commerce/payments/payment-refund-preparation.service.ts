import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type CommercePaymentAttemptState, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { MARKETPLACE_PAYMENT, type MarketplaceRuntime } from './payment-runtime';
import { ownsPaymentLease, type PaymentReconciliationLease, paymentTransaction } from './payment-transactions';
import { reconcilableStates, type RefundPreparationReason, SandboxPaymentEvidenceService, type SandboxRefundEvidence } from './sandbox-payment-evidence.service';

type ChargeProof = Extract<SandboxRefundEvidence, { kind: 'proven-charge' }>;
type PreparationResult = Exclude<SandboxRefundEvidence, ChargeProof>
  | { kind: 'prepared' }
  | { kind: 'pending'; reason: 'lease-lost' }
  | { kind: 'review'; reason: 'payment-reference-conflict' };

@Injectable()
export class PaymentRefundPreparationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly evidence: SandboxPaymentEvidenceService,
    @Inject(MARKETPLACE_PAYMENT) private readonly runtime: MarketplaceRuntime | null,
  ) {}

  async prepare(attemptId: string, reason: RefundPreparationReason, lease: PaymentReconciliationLease): Promise<PreparationResult> {
    if (!this.runtime) return { kind: 'pending', reason: 'attempt-unavailable' };
    const { accountId } = this.runtime;
    if (!await ownsPaymentLease(this.prisma, attemptId, accountId, lease)) return { kind: 'pending', reason: 'lease-lost' };
    const proof = await this.evidence.verifyRefund(attemptId, reason);
    if (proof.kind !== 'proven-charge') return proof;
    if (proof.accountId !== accountId || proof.attemptId !== attemptId) return { kind: 'review', reason: 'correlation' };
    try {
      return await paymentTransaction(this.prisma, (tx) => this.recordPlan(tx, proof, reason, lease));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return { kind: 'review', reason: 'payment-reference-conflict' };
      }
      throw error;
    }
  }

  private async recordPlan(tx: Prisma.TransactionClient, proof: ChargeProof, reason: RefundPreparationReason, lease: PaymentReconciliationLease): Promise<PreparationResult> {
    const { attemptId, checkoutId, accountId, conversationId, tokenDigest, tokenSource, paymentId, lines } = proof;
    // Serialize with new checkout attempts, hold acceptance and no-charge release.
    await tx.$queryRaw`SELECT id FROM commerce_checkouts WHERE id = ${checkoutId} FOR UPDATE`;
    const [attempt] = await tx.$queryRaw<{
      state: CommercePaymentAttemptState; tokenDigest: string | null; providerPaymentId: string | null;
    }[]>`
      SELECT state, token_digest AS "tokenDigest", provider_payment_id AS "providerPaymentId"
      FROM commerce_payment_attempts WHERE id = ${attemptId} AND account_id = ${accountId}
        AND checkout_id = ${checkoutId} AND conversation_id = ${conversationId} AND dispatch_claimed_at IS NOT NULL FOR UPDATE
    `;
    if (!attempt || (reason === 'late-charge' ? attempt.state !== 'NO_CHARGE' : !reconcilableStates.includes(attempt.state))) {
      return { kind: 'pending', reason: 'attempt-unavailable' };
    }
    if (attempt.providerPaymentId) return { kind: 'review', reason: 'payment-reference-conflict' };
    if (tokenSource === 'hosted' ? attempt.tokenDigest !== tokenDigest : attempt.tokenDigest && attempt.tokenDigest !== tokenDigest) {
      return { kind: 'review', reason: 'correlation' };
    }
    const eventScope = { accountId, conversationId };
    if (tokenSource === 'notification' || reason === 'late-charge') {
      const matched = await tx.commercePaymentNotification.findFirst({ where: {
        ...eventScope, tokenDigest, paymentId, ...(reason === 'late-charge' ? { status: 'SUCCESS' } : {}),
      }, select: { eventKey: true } });
      if (!matched) return { kind: 'review', reason: 'correlation' };
    }
    if (tokenSource === 'notification' && await tx.commercePaymentNotification.findFirst({
      where: { ...eventScope, tokenDigest: { not: tokenDigest } }, select: { eventKey: true },
    })) return { kind: 'review', reason: 'ambiguous-token' };

    const orders = await tx.commerceOrder.findMany({ where: { checkoutId }, select: {
      state: true, lines: { select: { id: true, subtotalMinor: true } },
    } });
    const frozen = new Map(orders.flatMap((order) => order.lines.map((line) => [line.id, line.subtotalMinor] as const)));
    if (!frozen.size || frozen.size !== lines.length || lines.some((line) => frozen.get(line.orderLineId) !== line.amountMinor) ||
      (reason === 'non-3ds' && orders.some((order) => order.state !== 'CREATED' && order.state !== 'CANCELLED'))) {
      return { kind: 'review', reason: 'correlation' };
    }
    if (!await ownsPaymentLease(tx, attemptId, accountId, lease)) return { kind: 'pending', reason: 'lease-lost' };
    await tx.commercePaymentAttempt.update({ where: { id: attemptId }, data: {
      state: reason === 'late-charge' ? 'NO_CHARGE' : 'RECONCILING', providerPaymentId: paymentId, acceptedTokenDigest: tokenDigest,
      reconcileAfter: null, reconcileLeaseId: null, reconcileLeaseUntil: null, reconcileIssue: 'refund-prepared',
    } });
    const allocated = lines.map(({ transactionId }) => ({ accountId, transactionId, attemptId }));
    await tx.commerceProviderTransaction.createMany({ data: allocated });
    await tx.commerceRefundPlan.create({ data: { attemptId, accountId, reason } });
    await tx.commerceRefundOperation.createMany({ data: lines.map((line) => ({
      ...line, attemptId, accountId, originReason: reason, conversationId: randomUUID(),
    })) });
    return { kind: 'prepared' };
  }
}
