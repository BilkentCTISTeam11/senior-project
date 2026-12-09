import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { type PlanDefinition } from '../generated/prisma/client';
import { paymentsEnabled } from './rules';

/** A plan someone would pay for: a TL or a USD price above zero. */
export const isPaidPlan = (plan: Pick<PlanDefinition, 'price' | 'priceUsdCents'>): boolean =>
  Number(plan.price) > 0 || (plan.priceUsdCents ?? 0) > 0;

/**
 * S6 §4.9 (owner Q3): while payments are off a paid plan is assigned by an admin only — a self-service switch to it answers
 * `PLAN_ADMIN_ONLY` (403). With `PAYMENTS_ENABLED=true` there is still no checkout to send the user to, so the switch is
 * refused as `PAYMENTS_UNAVAILABLE` (503) instead of granting a paid plan for free. Free plans pass.
 */
export function assertSelfServePlan(
  plan: Pick<PlanDefinition, 'price' | 'priceUsdCents'>,
  env: Record<string, string | undefined> = process.env,
): void {
  if (!isPaidPlan(plan)) return;
  if (!paymentsEnabled(env)) {
    throw new ForbiddenException({ code: 'PLAN_ADMIN_ONLY', message: 'Paid plans are assigned by the Renoda team while payments are not open yet.' });
  }
  throw new ServiceUnavailableException({ code: 'PAYMENTS_UNAVAILABLE', message: 'Checkout is not available yet.' });
}
