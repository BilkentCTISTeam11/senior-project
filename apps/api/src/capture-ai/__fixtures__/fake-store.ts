import { randomUUID } from 'node:crypto';
import type { StoredJudgement } from '../judge-answer';
import { underAdminCap, underDailyCaps, type JudgeLineage, type JudgeSkipReason } from '../judge-rules';
import type { ClaimedJudgement, EnrolOutcome, JudgementRow } from '../judge-store';

/**
 * OC-08 08b-1: an in-memory `CaptureJudgeStore` with the semantics of its SQL (lease-guarded writes, the claim's conditions,
 * the two partial unique indexes, the caps of `enrol`), for the runner and service specs. The SQL itself runs in the e2e.
 */
export interface FakeRow {
  id: string;
  assetId: string;
  rootAssetId: string;
  evidenceId: string | null;
  trigger: 'AUTO' | 'ADMIN';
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
  /** What `candidates` returns (the SQL's first cut is not modelled; the service's rules decide). */
  candidateIds: string[] = [];
  /** Called inside `finish` before the guard, to simulate a lease lost during the call. */
  beforeFinish?: (row: FakeRow) => void;

  async lineage(assetId: string) { return this.lineages.get(assetId) ?? null; }
  async candidates() { return this.candidateIds.map((id) => ({ id })); }
  async hasAutoRow(assetId: string, evidenceId: string, promptVersion: string) {
    return this.rows.some((row) => row.assetId === assetId && row.evidenceId === evidenceId && row.promptVersion === promptVersion && row.trigger === 'AUTO');
  }

  async enrol(input: {
    assetId: string; rootAssetId: string; evidenceId: string; trigger: 'AUTO' | 'ADMIN'; promptVersion: string; vendorId: string; productId: string;
    requestedById?: string; onInserted?: (tx: never, id: string) => Promise<void>;
  }): Promise<EnrolOutcome> {
    const dayStart = new Date(Date.now()).setUTCHours(0, 0, 0, 0);
    const today = this.rows.filter((row) => row.createdAt >= dayStart && row.status !== 'SKIPPED' && row.trigger === input.trigger);
    if (input.trigger === 'AUTO') {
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
    return { id: row.id, assetId: row.assetId, rootAssetId: row.rootAssetId, evidenceId: row.evidenceId, trigger: row.trigger, attempts: row.attempts, leaseToken: row.leaseToken, createdAt: new Date(row.createdAt) };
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
  async setInputsHash(claim: ClaimedJudgement, inputsHash: string) {
    const row = this.held(claim);
    if (!row) return false;
    row.inputsHash = inputsHash;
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
    return this.rows.filter((row) => row.status === 'PENDING' && row.createdAt < Date.now() - 600_000).length;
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
