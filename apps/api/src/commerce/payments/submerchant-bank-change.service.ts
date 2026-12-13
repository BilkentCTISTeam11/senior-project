import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { suspendedError, suspendedUntil } from '../../auth/account-status';
import { type AuthUser } from '../../auth/auth.types';
import { StepUpService } from '../../auth/step-up/step-up.service';
import { type CommerceSubmerchantBankChange, type Prisma, type Role, type UserStatus } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { vendorCanReadCommerce } from '../panel-access';
import { MARKETPLACE_PAYMENT, type MarketplaceRuntime } from './payment-runtime';
import { paymentTransaction } from './payment-transactions';
import { bankLookup, type BankLookup, type BankRecipient } from './submerchant-bank-contract';

type Change = CommerceSubmerchantBankChange;
type BankState = Change['state'] | 'NOT_STARTED';
type Status = { state: BankState; verifiedAt: Date | null; canSubmit: boolean; canRecheck: boolean };
type ReadDb = Pick<Prisma.TransactionClient, '$queryRaw'>;

function blocked(): never {
  throw new ConflictException({ code: 'COMMERCE_BANK_CHANGE_UNAVAILABLE' });
}

async function hasPaymentHistory(db: ReadDb, vendorId: string) {
  const [row] = await db.$queryRaw<{ exists: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM commerce_orders o JOIN commerce_payment_attempts a ON a.checkout_id = o.checkout_id
      WHERE o.vendor_id = ${vendorId}
    )
  `;
  return row!.exists;
}

@Injectable()
export class SubmerchantBankChangeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stepUp: StepUpService,
    @Inject(MARKETPLACE_PAYMENT) private readonly runtime: MarketplaceRuntime | null,
  ) {}

  private sandbox() {
    if (!this.runtime || this.stepUp.mode !== 'enforce') throw new NotFoundException();
    return this.runtime;
  }

  private ready(runtime: MarketplaceRuntime) {
    return runtime.bankChangesReady === true && !runtime.checkoutReady;
  }

  private async fresh(user: AuthUser) {
    if (await this.stepUp.freshUntil(user) === null) throw this.stepUp.required(await this.stepUp.methodFor(user));
  }

  private changes(db: Prisma.TransactionClient, vendorId: string, accountId: string) {
    return db.commerceSubmerchantBankChange.findMany({
      where: { vendorId, accountId }, orderBy: [{ state: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }], take: 1,
    });
  }

  private receipt(change: Change | undefined, canSubmit: boolean): Status {
    return {
      state: change?.state ?? 'NOT_STARTED', verifiedAt: change?.verifiedAt ?? null,
      canSubmit, canRecheck: change?.state === 'DISPATCHING',
    };
  }

  async status(vendorId: string) {
    const runtime = this.sandbox();
    const [change] = await this.changes(this.prisma, vendorId, runtime.accountId);
    if (!this.ready(runtime) && !change) throw new NotFoundException();
    const enrolled = await this.prisma.commerceSubmerchant.findFirst({
      where: { vendorId, accountId: runtime.accountId, state: 'ACTIVE', providerKey: { not: null } }, select: { vendorId: true },
    });
    const canSubmit = Boolean(enrolled) && change?.state !== 'DISPATCHING' && this.ready(runtime)
      && !(await this.bankLedger(this.prisma, vendorId)).pending && !(await hasPaymentHistory(this.prisma, vendorId));
    return this.receipt(change, canSubmit);
  }

  private async lockEnrollment(tx: Prisma.TransactionClient, user: AuthUser, vendorId: string, runtime: MarketplaceRuntime) {
    const [actor] = await tx.$queryRaw<{ role: Role; status: UserStatus; suspendedUntil: Date | null }[]>`
      SELECT u.role, u.status, u.suspended_until AS "suspendedUntil" FROM users u
      WHERE u.id = ${user.id} AND u.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id) FOR SHARE OF u
    `;
    if (!actor || actor.role !== 'VENDOR_USER') throw new ForbiddenException();
    const until = suspendedUntil(actor);
    if (until !== undefined) throw suspendedError(until);
    const [store] = await tx.$queryRaw<{ slug: string }[]>`
      SELECT v.slug FROM vendor_profiles v JOIN vendor_members m ON m.vendor_id = v.id
      WHERE v.id = ${vendorId} AND v.status = 'APPROVED' AND m.user_id = ${user.id} AND m.role = 'OWNER'
      FOR NO KEY UPDATE OF v FOR SHARE OF m
    `;
    if (!store || !vendorCanReadCommerce('APPROVED', store.slug)) throw new ForbiddenException();
    const [merchant] = await tx.$queryRaw<{
      externalId: string; legalType: string; providerKey: string; enrollmentConversation: string;
    }[]>`
      SELECT external_id AS "externalId", legal_type AS "legalType", provider_key AS "providerKey",
        conversation_id AS "enrollmentConversation"
      FROM commerce_submerchants WHERE vendor_id = ${vendorId} AND account_id = ${runtime.accountId}
        AND state = 'ACTIVE' AND provider_key IS NOT NULL FOR SHARE
    `;
    if (!merchant) blocked();
    let providerKey: string;
    try {
      providerKey = runtime.vault.open(['submerchant', runtime.accountId, vendorId], merchant.providerKey);
    } catch {
      blocked();
    }
    const reference = bankLookup.safeParse({
      conversationId: randomUUID(), externalId: merchant.externalId, submerchantKey: providerKey, type: merchant.legalType,
    });
    if (!reference.success) blocked();
    return {
      reference: reference.data,
      digest: runtime.vault.digest('bank-profile', runtime.accountId, JSON.stringify([
        'enrollment', vendorId, merchant.externalId, merchant.legalType, merchant.enrollmentConversation, providerKey,
      ])),
    };
  }

  private digest(runtime: MarketplaceRuntime, vendorId: string, value: string) {
    return runtime.vault.digest('bank-iban', runtime.accountId, JSON.stringify([vendorId, value]));
  }

  private profileDigest(runtime: MarketplaceRuntime, vendorId: string, profile: NonNullable<BankRecipient['profile']>) {
    return runtime.vault.digest('bank-profile', runtime.accountId, JSON.stringify(['profile', vendorId, profile]));
  }

  private async providerRead(runtime: MarketplaceRuntime, reference: BankLookup) {
    const result = await runtime.provider.readSubmerchantBank({ ...reference, conversationId: randomUUID() }).catch(() => null);
    return result?.kind === 'ok' && result.value.profile ? { ...result.value, profile: result.value.profile } : null;
  }

  private async bankLedger(tx: ReadDb, vendorId: string) {
    const [ledger] = await tx.$queryRaw<{ version: bigint; pending: boolean }[]>`
      SELECT COUNT(*) AS version, COALESCE(BOOL_OR(state = 'DISPATCHING'), false) AS pending
      FROM commerce_submerchant_bank_changes WHERE vendor_id = ${vendorId}
    `;
    return ledger!;
  }

  private async availableVersion(tx: Prisma.TransactionClient, vendorId: string) {
    const ledger = await this.bankLedger(tx, vendorId);
    if (ledger.pending || await hasPaymentHistory(tx, vendorId)) blocked();
    return ledger.version;
  }

  async submit(user: AuthUser, vendorId: string, requestKey: string, iban: string) {
    const runtime = this.sandbox();
    const { accountId } = runtime;
    const targetDigest = this.digest(runtime, vendorId, iban);
    const existing = async (tx: Prisma.TransactionClient, enrollmentDigest: string) => {
      const change = await tx.commerceSubmerchantBankChange.findUnique({
        where: { vendorId_accountId_requestKey: { vendorId, accountId, requestKey } },
      });
      if (change && (change.targetDigest !== targetDigest || change.enrollmentDigest !== enrollmentDigest)) {
        throw new ConflictException({ code: 'COMMERCE_IDEMPOTENCY_CONFLICT' });
      }
      return change;
    };
    await this.fresh(user);
    const preflight = await paymentTransaction(this.prisma, async (tx) => {
      const enrollment = await this.lockEnrollment(tx, user, vendorId, runtime);
      const prior = await existing(tx, enrollment.digest);
      if (prior) return { prior };
      if (!this.ready(runtime)) throw new NotFoundException();
      const version = await this.availableVersion(tx, vendorId);
      return { enrollment, version };
    });
    if (preflight.prior) return this.receipt(preflight.prior, false);
    const observed = await this.providerRead(runtime, preflight.enrollment.reference);
    if (!observed) blocked();

    const booked = await paymentTransaction(this.prisma, async (tx) => {
      const enrollment = await this.lockEnrollment(tx, user, vendorId, runtime);
      await this.fresh(user);
      if (enrollment.digest !== preflight.enrollment.digest || !this.ready(runtime)) blocked();
      const prior = await existing(tx, enrollment.digest);
      if (prior) return { change: prior, send: false };
      // A fully completed change can supersede the observed bank profile during the provider read.
      if (await this.availableVersion(tx, vendorId) !== preflight.version) blocked();
      const matched = this.digest(runtime, vendorId, observed.iban) === targetDigest;
      const change = await tx.commerceSubmerchantBankChange.create({ data: {
        vendorId, accountId, requestKey, enrollmentDigest: enrollment.digest, targetDigest,
        profileDigest: this.profileDigest(runtime, vendorId, observed.profile), conversationId: randomUUID(),
        state: matched ? 'VERIFIED' : 'DISPATCHING', verifiedAt: matched ? new Date() : null,
      } });
      return { change, send: !matched };
    }, true);
    if (!booked.send) return this.receipt(booked.change, booked.change.state === 'VERIFIED');

    await runtime.provider.changeSubmerchantBank({
      conversationId: booked.change.conversationId, submerchantKey: preflight.enrollment.reference.submerchantKey,
      iban, profile: observed.profile,
    }).catch(() => null);
    return this.verify(user, vendorId, runtime, booked.change, preflight.enrollment.reference);
  }

  async recheck(user: AuthUser, vendorId: string) {
    const runtime = this.sandbox();
    await this.fresh(user);
    const pending = await paymentTransaction(this.prisma, async (tx) => {
      const enrollment = await this.lockEnrollment(tx, user, vendorId, runtime);
      const [change] = await this.changes(tx, vendorId, runtime.accountId);
      if (!change || change.enrollmentDigest !== enrollment.digest) blocked();
      return { enrollment, change };
    });
    if (pending.change.state === 'VERIFIED') return this.receipt(pending.change, this.ready(runtime));
    return this.verify(user, vendorId, runtime, pending.change, pending.enrollment.reference);
  }

  private async verify(user: AuthUser, vendorId: string, runtime: MarketplaceRuntime, change: Change, reference: BankLookup) {
    const observed = await this.providerRead(runtime, reference);
    if (!observed || change.targetDigest !== this.digest(runtime, vendorId, observed.iban)
      || change.profileDigest !== this.profileDigest(runtime, vendorId, observed.profile)) return this.receipt(change, false);
    const record = await paymentTransaction(this.prisma, async (tx) => {
      const enrollment = await this.lockEnrollment(tx, user, vendorId, runtime);
      await this.fresh(user);
      if (enrollment.digest !== change.enrollmentDigest) blocked();
      await tx.commerceSubmerchantBankChange.updateMany({
        where: { id: change.id, vendorId, accountId: runtime.accountId, state: 'DISPATCHING' },
        data: { state: 'VERIFIED', verifiedAt: new Date() },
      });
      return tx.commerceSubmerchantBankChange.findUniqueOrThrow({ where: { id: change.id } });
    });
    return this.receipt(record, this.ready(runtime));
  }
}
