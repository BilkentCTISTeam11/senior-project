import type { PhotoModelCharge, PhotoModelChargeRequest } from '../charge';
import type { PhotoModelDb } from '../run-store';

/**
 * OC-17 B4: a test stand-in for the credits port with a balance per vendor and main's `spend`/`refund` contract: a key
 * already charged answers OK without charging again; a refunded key is final (charging it again is an error, as main's 409
 * SCAN_OPERATION_REFUNDED); a charge that cannot be paid answers EXHAUSTED and changes nothing; a refund of an unknown or
 * refunded key changes nothing. It ignores the transaction (`db`), so it cannot show a rollback: the db-check shows that.
 */
export class MemoryCharge implements PhotoModelCharge {
  readonly balance = new Map<string, number>();
  readonly spends = new Map<string, { vendorId: string; kind: string; credits: number; refunded: boolean }>();
  readonly calls: { op: 'charge' | 'refund'; vendorId: string; key: string; kind?: string; credits?: number; answer?: string }[] = [];

  constructor(balances: Record<string, number> = {}) {
    for (const [vendorId, credits] of Object.entries(balances)) this.balance.set(vendorId, credits);
  }

  async charge(vendorId: string, request: PhotoModelChargeRequest, _db?: PhotoModelDb): Promise<'OK' | 'EXHAUSTED'> {
    const existing = this.spends.get(`${vendorId}:${request.operationKey}`);
    let answer: 'OK' | 'EXHAUSTED';
    if (existing) {
      if (existing.refunded) throw new Error('SCAN_OPERATION_REFUNDED');
      if (existing.kind !== request.kind) throw new Error('SCAN_OPERATION_CONFLICT');
      answer = 'OK';
    } else if ((this.balance.get(vendorId) ?? 0) < request.credits) {
      answer = 'EXHAUSTED';
    } else {
      this.balance.set(vendorId, (this.balance.get(vendorId) ?? 0) - request.credits);
      this.spends.set(`${vendorId}:${request.operationKey}`, { vendorId, kind: request.kind, credits: request.credits, refunded: false });
      answer = 'OK';
    }
    this.calls.push({ op: 'charge', vendorId, key: request.operationKey, kind: request.kind, credits: request.credits, answer });
    return answer;
  }

  async refund(vendorId: string, operationKey: string, _db?: PhotoModelDb): Promise<void> {
    this.calls.push({ op: 'refund', vendorId, key: operationKey });
    const spend = this.spends.get(`${vendorId}:${operationKey}`);
    if (!spend || spend.refunded) return;
    spend.refunded = true;
    this.balance.set(vendorId, (this.balance.get(vendorId) ?? 0) + spend.credits);
  }

  /** The charges that took credits and were not given back. */
  charged(): { key: string; kind: string; credits: number }[] {
    return [...this.spends.entries()].filter(([, spend]) => !spend.refunded).map(([key, spend]) => ({ key: key.slice(key.indexOf(':') + 1), kind: spend.kind, credits: spend.credits }));
  }
}
