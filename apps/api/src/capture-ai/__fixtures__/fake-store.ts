import { randomUUID } from 'node:crypto';
import type { StoredJudgement } from '../judge-answer';
import {
  JUDGE_PRODUCT_DAILY, JUDGE_VENDOR_BUDGET_CODE, JUDGE_VENDOR_DAILY, underAdminCap, underDailyCaps, type JudgeLineage, type JudgeSkipReason,
} from '../judge-rules';
import type { CandidateCursor, ClaimedJudgement, EnrolOutcome, JudgeTrigger, JudgementRow, VendorLineageFacts } from '../judge-store';

/**
 * OC-08 08b-1: an in-memory `CaptureJudgeStore` with the semantics of its SQL (lease-guarded writes, the claim's conditions,
 * the two partial unique indexes, the caps of `enrol`), for the runner and service specs. The SQL itself runs in the e2e.
 */
export interface FakeRow {
  id: string;
  assetId: string;
  rootAssetId: string;
  evidenceId: string | null;
  trigger: JudgeTrigger;
  status: 'PENDING' | 'DONE' | 'SKIPPED' | 'FAILED';
  skipReason: JudgeSkipReason | null;
  failureCode: string | null;
  promptVersion: string;
  attempts: number;
  nextAttemptAt: number | null;
  leaseUntil: number | null;
  leaseToken: string | null;
  inputsHash: string | null;
  answer: StoredJudgement | null;
  model: string | null;
  aiCallId: string | null;
  vendorId: string;
  productId: string;
  createdAt: number;
  finishedAt: number | null;
}

export class FakeJudgeStore {
  rows: FakeRow[] = [];
  lineages = new Map<string, JudgeLineage>();
  /**
   * The assets `candidates` may return. Of the SQL's first cut only what the 08b-1 review moved into it is modelled (no PENDING
   * row, the day's AUTO caps, a vendor deferred to next month, the keyset by id); the service's rules decide the rest.
   */
  candidateIds: string[] = [];
  /** Every `candidates` call's cursor, for the keyset tests. */
  candidateCursors: CandidateCursor[] = [];
  /** Called inside `finish` before the guard, to simulate a lease lost during the call. */
  beforeFinish?: (row: FakeRow) => void;

  async lineage(assetId: string) { return this.lineages.get(assetId) ?? null; }
  async candidates(_promptVersion?: string, _required?: number, limit = 50, after: CandidateCursor = null) {
    this.candidateCursors.push(after);
    const now = Date.now();
    const dayStart = new Date(now).setUTCHours(0, 0, 0, 0);
    const today = this.rows.filter((row) => row.trigger === 'AUTO' && row.status !== 'SKIPPED' && row.createdAt >= dayStart);
    const count = (key: 'vendorId' | 'productId', value: string | null | undefined) => today.filter((row) => row[key] === value).length;
    const atCeiling = new Set(this.rows.filter((row) => row.status === 'PENDING' && row.failureCode === JUDGE_VENDOR_BUDGET_CODE && (row.nextAttemptAt ?? 0) > now).map((row) => row.vendorId));
    return [...this.candidateIds].sort()
      .filter((id) => after === null || id > after)
      .filter((id) => {
        const asset = this.lineages.get(id)?.asset;
        if (this.rows.some((row) => row.assetId === id && row.status === 'PENDING')) return false;
        if (!asset) return true;
        return count('vendorId', asset.vendorId) < JUDGE_VENDOR_DAILY && count('productId', asset.productId) < JUDGE_PRODUCT_DAILY && !atCeiling.has(asset.vendorId ?? '');
      })
      .slice(0, limit)
      .map((id) => ({ id }));
  }
  /** OC-09 A1: as the store's one query answers it (today's AUTO rows that are not skipped, the vendor's deferred row). */
  async enrolmentFacts(input: { assetId: string; vendorId: string | null; productId: string; evidenceId: string | null; promptVersion: string }) {
    const now = Date.now();
    const dayStart = new Date(now).setUTCHours(0, 0, 0, 0);
    const today = this.rows.filter((row) => row.trigger === 'AUTO' && row.status !== 'SKIPPED' && row.createdAt >= dayStart && row.vendorId === input.vendorId);
    const pending = this.rows.filter((row) => row.assetId === input.assetId && row.status === 'PENDING').sort((a, b) => b.createdAt - a.createdAt)[0];
    const deferred = this.rows.filter((row) => row.vendorId === input.vendorId && row.status === 'PENDING' && row.failureCode === JUDGE_VENDOR_BUDGET_CODE && (row.nextAttemptAt ?? 0) > now)
      .map((row) => row.nextAttemptAt!);
    return {
      pendingEvidenceId: pending?.evidenceId ?? null,
      hasAutoRow: input.evidenceId !== null && this.rows.some((row) => row.assetId === input.assetId && row.evidenceId === input.evidenceId && row.promptVersion === input.promptVersion && row.trigger === 'AUTO'),
      today: { vendor: today.length, product: today.filter((row) => row.productId === input.productId).length },
      nextUtcDay: new Date(dayStart + 86_400_000),
      vendorBudgetUntil: deferred.length > 0 ? new Date(Math.min(...deferred)) : null,
    };
  }
  async hasAutoRow(assetId: string, evidenceId: string, promptVersion: string) {
    return this.rows.some((row) => row.assetId === assetId && row.evidenceId === evidenceId && row.promptVersion === promptVersion && row.trigger === 'AUTO');
  }

  async enrol(input: {
    assetId: string; rootAssetId: string; evidenceId: string; trigger: JudgeTrigger; promptVersion: string; vendorId: string; productId: string;
    requestedById?: string; onInserted?: (tx: never, id: string) => Promise<void>;
  }): Promise<EnrolOutcome> {
    const dayStart = new Date(Date.now()).setUTCHours(0, 0, 0, 0);
    const today = this.rows.filter((row) => row.createdAt >= dayStart && row.status !== 'SKIPPED' && row.trigger === input.trigger);
    if (input.trigger === 'CONFIRM') {
      // OC-11 A: one confirming row per lineage, ever; no daily cap.
      if (this.rows.some((row) => row.rootAssetId === input.rootAssetId && row.trigger === 'CONFIRM')) return { kind: 'CAPPED' };
    } else if (input.trigger === 'AUTO') {
      const vendor = today.filter((row) => row.vendorId === input.vendorId).length;
      const product = today.filter((row) => row.productId === input.productId).length;
      if (!underDailyCaps({ vendor, product })) return { kind: 'CAPPED' };
    } else if (!underAdminCap(today.filter((row) => row.assetId === input.assetId).length)) {
      return { kind: 'CAPPED' };
    }
    if (this.rows.some((row) => row.assetId === input.assetId && row.status === 'PENDING')) return { kind: 'CONFLICT' };
    if (input.trigger === 'AUTO' && await this.hasAutoRow(input.assetId, input.evidenceId, input.promptVersion)) return { kind: 'CONFLICT' };
    const id = randomUUID();
    this.rows.push({
      id, assetId: input.assetId, rootAssetId: input.rootAssetId, evidenceId: input.evidenceId, trigger: input.trigger, status: 'PENDING', skipReason: null,
      failureCode: null, promptVersion: input.promptVersion, attempts: 0, nextAttemptAt: null, leaseUntil: null, leaseToken: null, inputsHash: null,
      answer: null, model: null, aiCallId: null, vendorId: input.vendorId, productId: input.productId, createdAt: Date.now(), finishedAt: null,
    });
    if (input.rootAssetId !== input.assetId) {
      for (const row of this.rows) {
        if (row.assetId === input.rootAssetId && row.status === 'PENDING' && (row.leaseUntil === null || row.leaseUntil < Date.now())) {
          Object.assign(row, { status: 'SKIPPED', skipReason: 'SUPERSEDED', finishedAt: Date.now(), leaseUntil: null, leaseToken: null, nextAttemptAt: null });
        }
      }
    }
    await input.onInserted?.(undefined as never, id);
    return { kind: 'INSERTED', id };
  }

  async failInterrupted() {
    let n = 0;
    for (const row of this.rows) {
      if (row.status === 'PENDING' && row.attempts >= 2 && (row.leaseUntil === null || row.leaseUntil < Date.now())) {
        Object.assign(row, { status: 'FAILED', failureCode: 'INTERRUPTED', finishedAt: Date.now(), leaseUntil: null, leaseToken: null });
        n++;
      }
    }
    return n;
  }

  async claim(): Promise<ClaimedJudgement | null> {
    const now = Date.now();
    const row = [...this.rows].sort((a, b) => a.createdAt - b.createdAt).find((candidate) => candidate.status === 'PENDING' && candidate.attempts < 2
      && (candidate.nextAttemptAt === null || candidate.nextAttemptAt <= now) && (candidate.leaseUntil === null || candidate.leaseUntil < now));
    if (!row) return null;
    row.leaseToken = randomUUID();
    row.leaseUntil = now + 300_000;
    row.attempts++;
    return {
      id: row.id, assetId: row.assetId, rootAssetId: row.rootAssetId, evidenceId: row.evidenceId, trigger: row.trigger, attempts: row.attempts,
      leaseToken: row.leaseToken, createdAt: new Date(row.createdAt), childWaitOver: row.createdAt <= now - 20 * 60_000,
    };
  }

  private held(claim: ClaimedJudgement): FakeRow | undefined {
    return this.rows.find((row) => row.id === claim.id && row.leaseToken === claim.leaseToken && row.status === 'PENDING');
  }

  async release(claim: ClaimedJudgement, change: { countAttempt: boolean; afterMs: number; code: string }) {
    const row = this.held(claim);
    if (!row) return false;
    Object.assign(row, { attempts: row.attempts - (change.countAttempt ? 0 : 1), leaseUntil: null, leaseToken: null, nextAttemptAt: Date.now() + Math.max(1000, change.afterMs), failureCode: change.code });
    return true;
  }
  async fail(claim: ClaimedJudgement, code: string) {
    const row = this.held(claim);
    if (!row) return false;
    Object.assign(row, { status: 'FAILED', failureCode: code, finishedAt: Date.now(), leaseUntil: null, leaseToken: null, nextAttemptAt: null });
    return true;
  }
  async skip(claim: ClaimedJudgement, reason: JudgeSkipReason) {
    const row = this.held(claim);
    if (!row) return false;
    Object.assign(row, { status: 'SKIPPED', skipReason: reason, failureCode: null, finishedAt: Date.now(), leaseUntil: null, leaseToken: null, nextAttemptAt: null });
    return true;
  }
  async deferToNextMonth(claim: ClaimedJudgement) {
    const row = this.held(claim);
    if (!row) return false;
    const now = new Date(Date.now());
    const nextMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
    Object.assign(row, { attempts: row.attempts - 1, leaseUntil: null, leaseToken: null, nextAttemptAt: nextMonth, failureCode: JUDGE_VENDOR_BUDGET_CODE });
    return true;
  }
  async setInputsHash(claim: ClaimedJudgement, inputsHash: string) {
    const row = this.held(claim);
    if (!row || row.leaseUntil === null || row.leaseUntil <= Date.now()) return false;
    row.inputsHash = inputsHash;
    row.leaseUntil = Date.now() + 300_000;
    return true;
  }
  async finish(claim: ClaimedJudgement, answer: StoredJudgement, model: string, aiCallId: string) {
    const current = this.rows.find((row) => row.id === claim.id);
    if (current) this.beforeFinish?.(current);
    const row = this.held(claim);
    if (!row) return false;
    Object.assign(row, { status: 'DONE', answer, model, aiCallId, failureCode: null, finishedAt: Date.now(), leaseUntil: null, leaseToken: null, nextAttemptAt: null });
    return true;
  }
  async stalePendingCount() {
    const now = Date.now();
    return this.rows.filter((row) => row.status === 'PENDING' && row.createdAt < now - 600_000
      && (row.nextAttemptAt === null || row.nextAttemptAt <= now) && (row.leaseUntil === null || row.leaseUntil < now)).length;
  }
  async vendorLineages(assetIds: readonly string[]) {
    const map = new Map<string, VendorLineageFacts>();
    for (const id of assetIds) {
      const lineage = this.lineages.get(id);
      if (lineage) map.set(id, { status: lineage.asset.status, reviewedById: lineage.asset.reviewedById, childStatuses: lineage.children.map((child) => child.status) });
    }
    return map;
  }
  async forAssets(assetIds: readonly string[]) {
    const map = new Map<string, JudgementRow[]>();
    for (const row of this.rows) {
      if (!assetIds.includes(row.assetId)) continue;
      const list = map.get(row.assetId) ?? [];
      list.push(toJudgementRow(row));
      map.set(row.assetId, list);
    }
    return map;
  }
}

export function toJudgementRow(row: FakeRow): JudgementRow {
  return {
    id: row.id, assetId: row.assetId, trigger: row.trigger, status: row.status, skipReason: row.skipReason, failureCode: row.failureCode,
    promptVersion: row.promptVersion, attempts: row.attempts, nextAttemptAt: row.nextAttemptAt === null ? null : new Date(row.nextAttemptAt),
    score: row.answer?.score ?? null, layout: row.answer?.layout ?? null, detail: row.answer?.detail ?? null, materials: row.answer?.materials ?? null,
    flaws: row.answer?.flaws ?? null, advice: row.answer?.advice ?? null, noteTr: row.answer?.noteTr ?? null, model: row.model,
    createdAt: new Date(row.createdAt), finishedAt: row.finishedAt === null ? null : new Date(row.finishedAt),
  };
}
