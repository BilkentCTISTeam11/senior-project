import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { PhotoModelRoundStore } from './round-store';
import { NoCharge } from './charge';
import { PHOTO_MODEL_LIVE_STATUSES, PHOTO_MODEL_STEPS } from './run-state';
import {
  PHOTO_MODEL_PURGE_GRACE_SECONDS, PHOTO_MODEL_RENDER_DEADLINE_SECONDS, PHOTO_MODEL_SCRIPT_MAX_BYTES, PhotoModelRunStore, PhotoModelStoreError, waitMsOf, waitNonce,
  type ClaimedRun, type NewVersion, type PhotoModelDb,
} from './run-store';
import { PHOTO_MODEL_VIEWS, photoModelGlbKey, photoModelRenderKey } from './storage-keys';

/**
 * OC-10a part 2b: the stores' decisions around their SQL, against a recording fake client. The statements themselves run
 * against PostgreSQL in test/photo-model-runs.db-check.ts; here: what is refused before any statement, which guard each
 * write carries, and what each outcome is made from.
 */
type Call = { kind: 'query' | 'execute'; text: string; values: unknown[] };
type Respond = (call: Call) => unknown;

function fake(respond: Respond = () => undefined) {
  const calls: Call[] = [];
  const run = (kind: Call['kind']) => async (first: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
    const query = Array.isArray(first) ? Prisma.sql(first as unknown as TemplateStringsArray, ...values) : (first as Prisma.Sql);
    const call: Call = { kind, text: query.text.replace(/\s+/g, ' ').trim(), values: query.values };
    calls.push(call);
    const answer = respond(call);
    return answer === undefined ? (kind === 'query' ? [] : 1) : answer;
  };
  const client = { $queryRaw: run('query'), $executeRaw: run('execute') };
  const prisma = { ...client, $transaction: async (work: (tx: typeof client) => unknown) => work(client) } as unknown as PrismaService;
  const runs = new PhotoModelRunStore(prisma, new NoCharge());
  return { runs, rounds: new PhotoModelRoundStore(prisma, runs), calls, tx: client as unknown as PhotoModelDb };
}

const RUN = '0198a7c2-1111-7222-8333-444455556666';
const VERSION = '0198a7c2-2222-7222-8333-444455556666';
const QUESTION = '0198a7c2-3333-7222-8333-444455556666';
const SHA = 'cd'.repeat(32);
const caps = { maxRounds: 6, productBudgetMicroUsd: 6_000_000n };
const claimed = (over: Partial<ClaimedRun> = {}): ClaimedRun => ({
  id: RUN, productId: 'p1', vendorId: 'v1', evidenceId: 'e1', scanAssetId: null, step: 'BUILD', engine: 'FAST', roundCalls: 0, attempts: 1, leaseToken: 'token-1',
  round: { id: 'round-1', origin: 'FIRST', layer: null, baseVersionId: null }, roundTasks: ['draft'], work: null, scanMeasure: null,
  worker: { tries: 0, done: false, failureCode: null, deadlinePassed: false }, promptVersion: 'pm-v1', operationId: `pm-${RUN}`,
  purgeDueAt: new Date(0), createdAt: new Date(0), claimedAt: new Date(0), ...over,
});
const version = (over: Partial<NewVersion> = {}): NewVersion => ({
  draft: { boxes: [] }, frame: null, buildReport: { issues: [] }, checks: [{ code: 'DETAIL_UNCHECKED', status: 'UNCHECKED' }],
  frameShas: [SHA, SHA, SHA], renderDeadlineSeconds: 360, ...over,
});
const HELD = "id = $ AND lease_token = $ AND status = 'RUNNING' AND lease_until > now()";
const guardOf = (text: string) => text.replace(/\$\d+/g, '$');
/** The guard of every write a worker job makes on a run: this run, at this step, at this try, without a result. */
const WAITING_FOR = "WHERE id = $1 AND status = 'WAITING_WORKER' AND step = $2 AND worker_tries = $3::int AND worker_result_at IS NULL";
const enrolInput = { productId: 'p1', vendorId: 'v1', evidenceId: 'e1', startedById: 'u1', scanAssetId: null, promptVersion: 'pm-v1', caps };

describe('PhotoModelRunStore.enrol', () => {
  const answers = (over: { vendor?: number; product?: number; spent?: string; inserted?: boolean; live?: boolean; product404?: boolean; scanOk?: boolean }): Respond => (call) => {
    if (call.text.startsWith('SELECT id FROM products')) return over.product404 ? [] : [{ id: 'p1' }];
    if (call.text.startsWith('SELECT id FROM assets_3d')) return over.scanOk === false ? [] : [{ id: 'a1' }];
    if (call.text.includes('AS vendor')) return [{ vendor: over.vendor ?? 0, product: over.product ?? 0 }];
    if (call.text.includes('AS spent')) return [{ rounds: 0, spent: over.spent ?? '0' }];
    if (call.text.startsWith('INSERT INTO photo_model_runs')) return over.inserted === false ? [] : [{ id: call.values[0] }];
    if (call.text.startsWith('SELECT id FROM photo_model_runs WHERE product_id')) return over.live ? [{ id: 'other' }] : [];
    return undefined;
  };

  it.each([[{ vendor: 10, product: 0 }], [{ vendor: 4, product: 3 }]])('a day cap %j inserts nothing', async (counts) => {
    const { runs, calls } = fake(answers(counts));
    expect(await runs.enrol(enrolInput)).toEqual({ kind: 'DAY_CAPPED' });
    // Minor 8: the product lock first, then the enrolment lock; then a due live run of the product is ended (minor 2).
    expect(calls[0]!.text).toBe('SELECT id FROM products WHERE id = $1 AND vendor_id = $2 AND deleted_at IS NULL FOR UPDATE');
    expect(calls[1]!.text).toContain("pg_advisory_xact_lock(hashtextextended('photo-model:enrol', 0))");
    expect(calls[2]!.text).toContain("SET status = 'EXPIRED', failure_code = due.reason");
    expect(calls[2]!.text).toContain('AND r.product_id = $1 AND');
    expect(calls[2]!.text).not.toContain('SKIP LOCKED');
    expect(calls.some((call) => call.text.startsWith('INSERT'))).toBe(false);
  });

  it('the product\'s spend cap, read from the ledger over all of its runs, inserts nothing', async () => {
    const { runs, calls } = fake(answers({ spent: '5340001' }));
    expect(await runs.enrol(enrolInput)).toEqual({ kind: 'PRODUCT_CAPPED' });
    const usage = calls.find((call) => call.text.includes('AS spent'))!;
    expect(usage.text).toContain('FROM ai_calls a WHERE a.operation_id = r.operation_id');
    expect(usage.text).toContain('WHERE r.product_id = $2');
    expect(usage.text).not.toMatch(/r\.status|photo_model_versions/);
    expect(calls.some((call) => call.text.startsWith('INSERT'))).toBe(false);
  });

  it('under the caps a PENDING row with its first round is inserted for the live product set, with the operation id pm-<id>', async () => {
    const { runs, calls } = fake(answers({ vendor: 9, product: 2, spent: '5340000' }));
    const outcome = await runs.enrol(enrolInput);
    expect(outcome.kind).toBe('INSERTED');
    const insert = calls.find((call) => call.text.startsWith('INSERT'))!;
    const id = insert.values[0] as string;
    expect(outcome).toEqual({ kind: 'INSERTED', id });
    expect(insert.values).toContain(`pm-${id}`);
    expect(insert.text).toContain('ON CONFLICT DO NOTHING');
    expect(insert.text).toContain("'FIRST', e.expires_at, now()");
    expect(insert.text).toContain("e.purpose = 'PRODUCT_PHOTOS' AND e.purged_at IS NULL AND e.expires_at > now()");
  });

  it('nothing inserted: a live run of the product is a conflict, otherwise the set is not the product\'s live set', async () => {
    expect(await fake(answers({ inserted: false, live: true })).runs.enrol(enrolInput)).toEqual({ kind: 'CONFLICT' });
    expect(await fake(answers({ inserted: false, live: false })).runs.enrol(enrolInput)).toEqual({ kind: 'NO_SET' });
  });

  it('a product that is not this vendor\'s or is deleted, and a scan that is not the product\'s, start nothing', async () => {
    const gone = fake(answers({ product404: true }));
    expect(await gone.runs.enrol(enrolInput)).toEqual({ kind: 'NO_PRODUCT' });
    expect(gone.calls).toHaveLength(1);
    const scan = fake(answers({ scanOk: false }));
    expect(await scan.runs.enrol({ ...enrolInput, scanAssetId: 'a9' })).toEqual({ kind: 'SCAN_INVALID' });
    expect(scan.calls.at(-1)!.text).toBe('SELECT id FROM assets_3d WHERE id = $1 AND product_id = $2');
    expect(scan.calls.some((call) => call.text.startsWith('INSERT'))).toBe(false);
    expect((await fake(answers({})).runs.enrol({ ...enrolInput, scanAssetId: 'a1' })).kind).toBe('INSERTED');
  });

  it('runs in the caller\'s transaction when given one', async () => {
    const outer = fake(answers({}));
    const inner = fake(answers({}));
    await outer.runs.enrol(enrolInput, inner.tx);
    expect(outer.calls).toHaveLength(0);
    expect(inner.calls.length).toBeGreaterThan(2);
  });
});

describe('PhotoModelRunStore: the claim and the writes after it', () => {
  it('the claim is one statement with a row lease, SKIP LOCKED and the four ways a run is due', async () => {
    const row = {
      id: RUN, product_id: 'p1', vendor_id: 'v1', evidence_id: 'e1', scan_asset_id: null, step: 'RENDER', attempts: 1, round_id: 'r1', round_origin: 'CORRECTION',
      round_layer: 'PARTS', round_base_version_id: VERSION, round_tasks: ['revise', 7], work: null, scan_measure: { feet: 3 }, worker_tries: 2, worker_done: true,
      worker_failure_code: null, deadline_passed: null, prompt_version: 'pm-v1', operation_id: `pm-${RUN}`, purge_due_at: new Date(1), created_at: new Date(2),
    };
    const { runs, calls } = fake(() => [row]);
    const run = await runs.claim();
    expect(calls).toHaveLength(1);
    const text = calls[0]!.text;
    expect(text).toContain("SET status = 'RUNNING', lease_until = now() + interval '480 seconds', lease_token = $1, attempts = attempts + 1");
    expect(text).toContain('FOR UPDATE SKIP LOCKED');
    expect(text).toContain('attempts < 3');
    expect(text).toContain("(status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= now()))");
    expect(text).toContain("(status = 'RUNNING' AND lease_until < now())");
    expect(text).toContain("(status = 'WAITING_WORKER' AND (worker_result_at IS NOT NULL OR worker_deadline_at <= now()))");
    expect(text).toContain("(status = 'WAITING_BUDGET' AND resume_at <= now())");
    expect(text).not.toMatch(/WAITING_VENDOR|READY|ACCEPTED/);
    expect(run).toMatchObject({
      id: RUN, step: 'RENDER', attempts: 1, leaseToken: calls[0]!.values[0], roundTasks: ['revise'], scanMeasure: { feet: 3 },
      round: { id: 'r1', origin: 'CORRECTION', layer: 'PARTS', baseVersionId: VERSION }, worker: { tries: 2, done: true, failureCode: null, deadlinePassed: false },
    });
    expect(await fake().runs.claim()).toBeNull();
  });

  it('every write after a claim is guarded by the id, the token, RUNNING and a lease that has not lapsed; a lost lease changes nothing', async () => {
    const lost = fake((call) => (call.kind === 'execute' ? 0 : []));
    const run = claimed();
    const scanRun = claimed({ step: 'PREPARE', roundTasks: [] });
    const waiting = claimed({ step: 'SCAN_MEASURE', worker: { tries: 1, done: true, failureCode: null, deadlinePassed: false } });
    expect(await lost.runs.renew(run)).toBe(false);
    expect(await lost.runs.advance(run, 'FIX', { draft: {} })).toBe(false);
    expect(await lost.runs.saveWork(run, { draft: {} })).toBe(false);
    expect(await lost.runs.noteCall(run, 'FIRST', 'fix')).toEqual({ kind: 'REFUSED' });
    expect(await lost.runs.unnoteCall(run, 'draft')).toBeNull();
    expect(await lost.runs.waitForWorker(scanRun, 'SCAN_MEASURE', 300)).toBeNull();
    expect(await lost.runs.enqueueAgain(waiting, 300)).toBeNull();
    expect(await lost.runs.release(run, { afterMs: 60_000, countAttempt: false, code: 'AI_BUSY' })).toBe(false);
    expect(await lost.runs.waitForBudget(run, 'VENDOR_BUDGET')).toBe(false);
    expect(await lost.runs.waitForVendor(waiting, { declared: {}, scan: {} })).toBe(false);
    expect(await lost.runs.failRound(run, 'DRAFT_UNUSABLE')).toBe(false);
    expect(await lost.runs.recordVersion(run, version())).toBeNull();
    expect(await lost.runs.finishRound(claimed({ step: 'RENDER' }))).toBeNull();
    expect(lost.calls).toHaveLength(13);
    for (const call of lost.calls) {
      const text = guardOf(call.text).replace(/\br\./g, '');
      expect(text).toContain(HELD);
      expect(call.values).toEqual(expect.arrayContaining([RUN, 'token-1']));
    }
    // The size question is not stored when the run could not be made to wait.
    expect(lost.calls.some((call) => call.text.startsWith('INSERT INTO photo_model_questions'))).toBe(false);
  });

  it('a step the state machine does not allow is refused before any statement', async () => {
    const { runs, calls } = fake();
    await expect(runs.advance(claimed({ step: 'DRAFT' }), 'RENDER')).rejects.toBeInstanceOf(PhotoModelStoreError);
    await expect(runs.advance(claimed({ step: 'PREPARE', roundTasks: [] }), 'SCAN_MEASURE')).rejects.toMatchObject({ code: 'STEP_NOT_ALLOWED' });
    await expect(runs.advance(claimed({ step: 'RENDER' }), 'READY')).rejects.toMatchObject({ code: 'STEP_NOT_ALLOWED' });
    await expect(runs.advance(claimed({ step: 'DRAFT' }), 'FIX')).rejects.toMatchObject({ code: 'STEP_NOT_ALLOWED' });
    await expect(runs.advance(claimed({ step: 'PREPARE', round: { id: 'r', origin: 'ANSWER', layer: null, baseVersionId: VERSION } }), 'DRAFT')).rejects.toMatchObject({ code: 'STEP_NOT_ALLOWED' });
    await expect(runs.recordVersion(claimed({ step: 'DRAFT' }), version())).rejects.toMatchObject({ code: 'STEP_NOT_ALLOWED' });
    await expect(runs.waitForWorker(claimed({ step: 'BUILD' }), 'SCAN_MEASURE', 300)).rejects.toMatchObject({ code: 'STEP_NOT_ALLOWED' });
    // The one waiting rule: a run can be made to wait for the vendor only from the scan measure, in a first round.
    await expect(runs.waitForVendor(claimed({ step: 'BUILD' }), {})).rejects.toMatchObject({ code: 'STEP_NOT_ALLOWED' });
    await expect(runs.waitForVendor(claimed({ step: 'DRAFT' }), {})).rejects.toMatchObject({ code: 'STEP_NOT_ALLOWED' });
    expect(calls).toHaveLength(0);
  });

  it('advance sets the step, starts the step\'s claim count again and keeps, replaces or clears the working state', async () => {
    const { runs, calls } = fake();
    expect(await runs.advance(claimed(), 'FIX')).toBe(true);
    expect(await runs.advance(claimed(), 'FIX', { draft: { boxes: [] } })).toBe(true);
    expect(await runs.advance(claimed(), 'FIX', null)).toBe(true);
    expect(calls[0]!.text).toContain('SET step = $1, attempts = 0');
    // Minor 1: only from the step it was claimed at, and what a worker job left on the row is cleared.
    expect(calls[0]!.text).toMatch(/lease_until > now\(\) AND step = \$4$/);
    expect(calls[0]!.values).toEqual(['FIX', RUN, 'token-1', 'BUILD']);
    expect(calls[0]!.text).toContain('worker_deadline_at = NULL, worker_tries = 0, worker_result_at = NULL, worker_failure_code = NULL');
    expect(calls[0]!.text).not.toContain('work =');
    expect(calls[1]!.values).toContain('{"draft":{"boxes":[]}}');
    expect(calls[2]!.text).toContain('work = $2::jsonb');
    expect(calls[2]!.values[1]).toBeNull();
  });

  it('review M4: a call is noted before it is sent; the bound is the row\'s, and what comes back is the row\'s list, not the caller\'s memory', async () => {
    const { runs, calls } = fake((call) => (call.text.includes('RETURNING round_tasks') ? [{ round_tasks: ['draft', 'draft', 'repair'] }] : undefined));
    // The claim object still says ['draft']; the row has moved on.
    expect(await runs.noteCall(claimed(), 'FIRST', 'repair')).toEqual({ kind: 'NOTED', started: ['draft', 'draft', 'repair'] });
    const text = calls[0]!.text;
    expect(text).toContain('round_tasks = round_tasks || to_jsonb($1::text)');
    // Review of part 8 (minor 6): the kind is checked against the row's own round and step.
    expect(text).toContain("(CASE WHEN round_origin = 'FIRST' THEN 'FIRST' WHEN round_origin = 'CORRECTION' AND round_layer = 'FRAME' AND step = 'FRAME' THEN 'FRAME' ELSE 'REVISE' END) = $4");
    expect(text).toContain('jsonb_array_length(round_tasks) < $5::int');
    expect(text).toContain('(SELECT count(*) FROM jsonb_array_elements_text(round_tasks) AS started(task) WHERE started.task = $6) = $7::int');
    expect(text).toContain('RETURNING round_tasks');
    // A first round holds at most 2 x 5 starts, and a first start needs zero earlier starts of the task.
    expect(calls[0]!.values.slice(3)).toEqual(['FIRST', 10, 'repair', 0]);
    await runs.noteCall(claimed(), 'FRAME', 'frameFix');
    expect(calls[1]!.values.slice(3)).toEqual(['FRAME', 4, 'frameFix', 0]);
    await runs.noteCall(claimed(), 'REVISE', 'revise');
    expect(calls[2]!.values.slice(3)).toEqual(['REVISE', 6, 'revise', 0]);
  });

  it('a task outside the round kind\'s list is refused before any statement; a refused row write is REFUSED', async () => {
    const { runs, calls } = fake();
    expect(await runs.noteCall(claimed(), 'FRAME', 'draft')).toEqual({ kind: 'REFUSED' });
    expect(await runs.noteCall(claimed(), 'REVISE', 'frame')).toEqual({ kind: 'REFUSED' });
    expect(await runs.noteCall(claimed(), 'FIRST', 'revise')).toEqual({ kind: 'REFUSED' });
    expect(calls).toHaveLength(0);
    expect(await runs.noteCall(claimed(), 'FIRST', 'draft')).toEqual({ kind: 'REFUSED' });
    expect(calls).toHaveLength(1);
  });

  it('a retry needs exactly one earlier start, and starts only while the product\'s booked spend is under its cap', async () => {
    const under = fake((call) => (call.text.includes('AS spent') ? [{ rounds: 0, spent: '5999999' }] : call.text.includes('RETURNING round_tasks') ? [{ round_tasks: ['draft', 'draft'] }] : undefined));
    expect(await under.runs.noteCall(claimed(), 'FIRST', 'draft', { retry: true, caps })).toEqual({ kind: 'NOTED', started: ['draft', 'draft'] });
    expect(under.calls[1]!.values.slice(3)).toEqual(['FIRST', 10, 'draft', 1]);
    const at = fake((call) => (call.text.includes('AS spent') ? [{ rounds: 0, spent: '6000000' }] : undefined));
    expect(await at.runs.noteCall(claimed(), 'FIRST', 'draft', { retry: true, caps })).toEqual({ kind: 'PRODUCT_CAPPED' });
    expect(at.calls.some((call) => call.text.startsWith('UPDATE'))).toBe(false);
    await expect(at.runs.noteCall(claimed(), 'FIRST', 'draft', { retry: true })).rejects.toMatchObject({ code: 'INPUT_INVALID' });
  });

  it('review M3: a start that was never billed is given back: only the last entry, and only when it is that task', async () => {
    const { runs, calls } = fake((call) => (call.text.includes('RETURNING round_tasks') ? [{ round_tasks: [] }] : undefined));
    expect(await runs.unnoteCall(claimed(), 'draft')).toEqual([]);
    expect(calls[0]!.text).toContain('SET round_tasks = round_tasks - (jsonb_array_length(round_tasks) - 1)');
    expect(calls[0]!.text).toContain('jsonb_array_length(round_tasks) > 0 AND round_tasks ->> (jsonb_array_length(round_tasks) - 1) = $3');
    expect(guardOf(calls[0]!.text)).toContain(HELD);
    expect(await fake().runs.unnoteCall(claimed(), 'draft')).toBeNull();
  });

  it('the vendor\'s own ceiling waits for the next UTC month, any other ceiling is looked at again in six hours', async () => {
    const { runs, calls } = fake();
    await runs.waitForBudget(claimed(), 'VENDOR_BUDGET');
    await runs.waitForBudget(claimed(), 'AI_BUDGET_EXCEEDED');
    expect(calls[0]!.text).toContain("resume_at = ((date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC'), failure_code = $1");
    expect(calls[1]!.text).toContain("resume_at = now() + ($1::int * interval '1 second'), failure_code = $2");
    expect(calls[1]!.values.slice(0, 2)).toEqual([6 * 3600, 'AI_BUDGET_EXCEEDED']);
    await expect(runs.waitForBudget(claimed(), 'no budget')).rejects.toMatchObject({ code: 'CODE_INVALID' });
  });

  it('a budget wait ends at the next UTC month and gives the attempt back; a release keeps the fault\'s code', async () => {
    const { runs, calls } = fake();
    await runs.waitForBudget(claimed(), 'VENDOR_BUDGET');
    await runs.release(claimed(), { afterMs: 900_000, countAttempt: true, code: 'AI_TIMEOUT' });
    await runs.release(claimed(), { afterMs: 10, countAttempt: false, code: 'AI_BUSY' });
    expect(calls[0]!.text).toContain("SET status = 'WAITING_BUDGET', attempts = GREATEST(attempts - 1, 0)");
    expect(calls[0]!.text).toContain("resume_at = ((date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC')");
    expect(calls[1]!.values).toEqual(expect.arrayContaining([0, 900, 'AI_TIMEOUT']));
    expect(calls[2]!.values).toEqual(expect.arrayContaining([1, 1, 'AI_BUSY']));
    await expect(runs.release(claimed(), { afterMs: 1, countAttempt: true, code: 'not a code' })).rejects.toMatchObject({ code: 'CODE_INVALID' });
  });

  it('the run waits for the vendor only with the size question, stored in the same transaction', async () => {
    const { runs, calls } = fake();
    const run = claimed({ step: 'SCAN_MEASURE' });
    expect(await runs.waitForVendor(run, { declared: { height: 0.8 }, scan: { height: 1.2 } })).toBe(true);
    expect(calls[0]!.text).toContain("SET status = 'WAITING_VENDOR', step = $1");
    expect(calls[0]!.values[0]).toBe('SIZE_QUESTION');
    expect(calls[1]!.text).toContain('INSERT INTO photo_model_questions');
    expect(calls[1]!.values).toEqual(expect.arrayContaining([RUN, null, 'CHECK', 'SIZE_MISMATCH', 'CHOICE', '["KEEP_ENTERED","USE_SCAN","NEW_SIZE"]']));
    await expect(runs.waitForVendor(run, { scan: { score: 3 } })).rejects.toMatchObject({ code: 'SCORE_KEY' });
  });

  it('the size answer puts the run back in the queue at DRAFT, only while it waits', async () => {
    const waiting = fake((call) => (call.text.includes('FOR UPDATE') ? [{ id: RUN }] : undefined));
    expect(await waiting.runs.answerSizeQuestion({ vendorId: 'v1', runId: RUN, answer: { choice: 'USE_SCAN' }, answeredById: 'u1' })).toBe(true);
    expect(waiting.calls[0]!.text).toContain("WHERE id = $1 AND vendor_id = $2 AND status = 'WAITING_VENDOR' FOR UPDATE");
    expect(waiting.calls[1]!.text).toContain("WHERE run_id = $3 AND code = 'SIZE_MISMATCH' AND status = 'OPEN'");
    expect(waiting.calls[2]!.text).toContain("SET status = 'PENDING', step = 'DRAFT'");
    const notWaiting = fake();
    expect(await notWaiting.runs.answerSizeQuestion({ vendorId: 'v1', runId: RUN, answer: { choice: 'USE_SCAN' }, answeredById: 'u1' })).toBe(false);
    expect(notWaiting.calls).toHaveLength(1);
  });
});

describe('PhotoModelRunStore: the worker', () => {
  it('waiting starts at try 1 with a deadline and no lease; a second enqueue needs a try left', async () => {
    // What PostgreSQL returns for the two waits: their deadlines in milliseconds (a bigint), one second apart.
    const { runs, calls } = fake((call) => (call.text.includes('RETURNING worker_tries') ? [{ worker_tries: 2, wait_ms: 1_794_000_001_000n }]
      : call.text.includes('AS wait_ms') ? [{ wait_ms: 1_794_000_000_000n }] : undefined));
    const first = await runs.waitForWorker(claimed({ step: 'PREPARE', roundTasks: [] }), 'SCAN_MEASURE', 300);
    expect(calls[0]!.text).toContain("SET status = 'WAITING_WORKER', step = $1, worker_tries = 1, worker_result_at = NULL, worker_failure_code = NULL");
    expect(calls[0]!.text).toContain('lease_until = NULL, lease_token = NULL');
    // Review of part 3c, minor 3: each wait has a nonce for its job id, made of its own deadline; no colon, no upper case.
    expect(calls[0]!.text).toContain('RETURNING (EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint AS wait_ms');
    expect(first).toBe((1_794_000_000_000n).toString(36));
    expect(first).toMatch(/^[0-9a-z]{1,16}$/);
    const again = await runs.enqueueAgain(claimed({ step: 'RENDER' }), 360);
    expect(again).toEqual({ tries: 2, wait: (1_794_000_001_000n).toString(36) });
    expect(again!.wait).not.toBe(first);
    expect(waitNonce('1794000000000')).toBe(first);
    expect(waitNonce(1_794_000_000_000)).toBe(first);
    expect(calls[1]!.text).toContain('worker_tries = worker_tries + 1');
    // OC-17: the deadline is bound twice (the column, and a build's `lastBuild.waitMs`), so the step is the fifth value.
    expect(calls[1]!.text).toContain('AND step = $5 AND step IN');
    expect(calls[1]!.text).toContain('worker_tries BETWEEN 1 AND $6::int');
    expect(calls[1]!.text).toContain('RETURNING worker_tries, (EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint AS wait_ms');
    expect(calls[1]!.values[5]).toBe(1);
    await expect(runs.enqueueAgain(claimed(), 0)).rejects.toMatchObject({ code: 'INPUT_INVALID' });
  });

  it('review of part 3c, M3: a job gives its try back by moving its own wait\'s deadline to now, and nothing else', async () => {
    const { runs, calls } = fake();
    expect(await runs.expireWorkerDeadline({ runId: RUN, step: 'RENDER', tries: 1 })).toBe(true);
    expect(calls[0]!.kind).toBe('execute');
    expect(calls[0]!.text).toBe(
      "UPDATE photo_model_runs SET worker_deadline_at = date_trunc('milliseconds', now()) WHERE id = $1 AND status = 'WAITING_WORKER' AND step = $2 AND worker_tries = $3::int AND worker_result_at IS NULL AND worker_deadline_at > now()");
    expect(calls[0]!.values).toEqual([RUN, 'RENDER', 1]);
    // The guard is the result writes' own (this run, this step, this try, no result), plus "only ever earlier".
    expect(guardOf(calls[0]!.text)).toContain(`${guardOf(WAITING_FOR)} AND worker_deadline_at > now()`);
    const refused = fake(() => 0);
    expect(await refused.runs.expireWorkerDeadline({ runId: RUN, step: 'SCAN_MEASURE', tries: 2 })).toBe(false);
    expect(refused.calls[0]!.values).toEqual([RUN, 'SCAN_MEASURE', 2]);
  });

  it('the scan job writes once, onto the waiting run of its own try', async () => {
    const { runs, calls } = fake();
    expect(await runs.recordScanResult({ runId: RUN, tries: 1, measure: { height: 0.8 } })).toBe(true);
    expect(await runs.recordScanResult({ runId: RUN, tries: 2, failureCode: 'BLENDER_UNAVAILABLE' })).toBe(true);
    for (const call of calls) expect(call.text).toContain("WHERE id = $3 AND status = 'WAITING_WORKER' AND step = 'SCAN_MEASURE' AND worker_tries = $4::int AND worker_result_at IS NULL");
    expect(calls[0]!.values).toEqual(['{"height":0.8}', null, RUN, 1]);
    expect(calls[1]!.values).toEqual([null, 'BLENDER_UNAVAILABLE', RUN, 2]);
    expect(await fake(() => 0).runs.recordScanResult({ runId: RUN, tries: 1, measure: {} })).toBe(false);
    await expect(runs.recordScanResult({ runId: RUN, tries: 1, measure: { symmetry: { score: 0.9 } } })).rejects.toMatchObject({ code: 'SCORE_KEY' });
  });

  const renders = PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(RUN, 2, SHA, view), bytes: 500_000 }));
  const target = { versionId: VERSION, runId: RUN, n: 2, tries: 1 };

  it('the render job writes once: onto the version while it is RENDERING and its run while it waits at RENDER with this try', async () => {
    const { runs, calls } = fake(() => [{ written: 1, ended: 1 }]);
    expect(await runs.recordRenderResult({ ...target, glbKey: photoModelGlbKey(RUN, 2, SHA), renders, validation: { ok: true } })).toBe(true);
    const text = calls[0]!.text;
    expect(text).toContain("v.status = 'RENDERING' AND v.round_id = r.round_id");
    expect(text).toContain("r.status = 'WAITING_WORKER' AND r.step = 'RENDER' AND r.worker_tries = $5::int AND r.worker_result_at IS NULL");
    expect(text).toContain("WHERE v.id = $11 AND v.run_id = run.id AND v.status = 'RENDERING'");
    expect(calls[0]!.values).toEqual(expect.arrayContaining(['READY', photoModelGlbKey(RUN, 2, SHA), JSON.stringify(renders), '{"ok":true}']));
    expect(await fake(() => [{ written: 0, ended: 0 }]).runs.recordRenderResult({ ...target, failureCode: 'RENDER_FAILED' })).toBe(false);
  });

  it('a failure that is the model\'s ends the version; an unavailable Blender leaves it RENDERING for another try', async () => {
    const { runs, calls } = fake(() => [{ written: 1, ended: 0 }]);
    await runs.recordRenderResult({ ...target, failureCode: 'VALIDATION', validation: { errors: ['TOO_LARGE'] } });
    await runs.recordRenderResult({ ...target, failureCode: 'BLENDER_UNAVAILABLE' });
    expect(calls[0]!.values).toEqual(expect.arrayContaining(['FAILED', 'VALIDATION', '{"errors":["TOO_LARGE"]}']));
    expect(calls[1]!.values).toContain('RENDERING');
    expect(calls[1]!.values).not.toContain('FAILED');
    expect(calls[1]!.text).toContain("::text <> 'RENDERING'");
  });

  it('keys outside this run and version are refused before any statement', async () => {
    const { runs, calls } = fake();
    const other = '0198a7c2-9999-7222-8333-444455556666';
    await expect(runs.recordRenderResult({ ...target, glbKey: photoModelGlbKey(other, 2, SHA), renders, validation: {} })).rejects.toMatchObject({ code: 'INPUT_INVALID' });
    await expect(runs.recordRenderResult({ ...target, glbKey: photoModelGlbKey(RUN, 3, SHA), renders, validation: {} })).rejects.toMatchObject({ code: 'INPUT_INVALID' });
    await expect(runs.recordRenderResult({ ...target, glbKey: photoModelGlbKey(RUN, 2, SHA), renders: renders.slice(1), validation: {} })).rejects.toMatchObject({ code: 'INPUT_INVALID' });
    await expect(runs.recordRenderResult({ ...target, glbKey: photoModelGlbKey(RUN, 2, SHA), renders, validation: { score: 1 } })).rejects.toMatchObject({ code: 'SCORE_KEY' });
    expect(calls).toHaveLength(0);
  });
});

describe('PhotoModelRunStore: versions', () => {
  it('a version takes the next n and its round from the run\'s own row, is stored with at most five questions, and the run waits for its render', async () => {
    const fakes = fake((call) => (call.text.includes('FOR UPDATE') ? [{ id: RUN }] : call.text.startsWith('INSERT INTO photo_model_versions') ? [{ id: call.values[0], n: 3 }] : undefined));
    const runs = fakes.runs;
    const calls = fakes.calls.slice(0, 0);
    Object.defineProperty(fakes.calls, 'push', { value: (call: Call) => { if (!call.text.includes('FOR UPDATE')) calls.push(call); return Array.prototype.push.call(fakes.calls, call); } });
    const questions = [
      { source: 'CHECK', code: 'LEG_COUNT', kind: 'COUNT', params: { scanFeet: 3 } },
      { source: 'CHECK', code: 'SIZE_MISMATCH', kind: 'CHOICE', options: ['KEEP_ENTERED', 'USE_SCAN'] },
      { source: 'MODEL', code: 'UNCERTAIN', kind: 'TEXT', text: 'Arka görünmüyor' },
      { source: 'MODEL', code: 'RATING', kind: 'TEXT', text: 'Kalite 9/10' },
    ];
    const made = await runs.recordVersion(claimed(), version({ questions }));
    expect(made).toEqual({ id: calls[0]!.values[0], n: 3 });
    const insert = calls[0]!.text;
    expect(insert).toContain('COALESCE((SELECT max(v.n) FROM photo_model_versions v WHERE v.run_id = r.id), 0) + 1, r.round_id, r.round_base_version_id, r.round_origin, r.round_layer');
    expect(insert).toContain("'RENDERING', now()");
    // OC-17: the version's engine is the run's own, read from the row; a FAST version stores no script.
    expect(insert).toContain("'RENDERING', now(), r.engine, $7::text FROM photo_model_runs r");
    expect(insert).toContain("r.lease_token = $9 AND r.status = 'RUNNING' AND r.engine = $10");
    expect(calls[0]!.values.slice(6)).toEqual([null, RUN, 'token-1', 'FAST']);
    // The size question never belongs to a version, and what does not parse is dropped.
    const stored = calls.filter((call) => call.text.startsWith('INSERT INTO photo_model_questions'));
    expect(stored.map((call) => [call.values[3], call.values[5]])).toEqual([[0, 'LEG_COUNT'], [1, 'UNCERTAIN']]);
    const wait = calls.at(-1)!;
    expect(wait.text).toContain("SET status = 'WAITING_WORKER', step = 'RENDER', worker_tries = 1");
    expect(wait.text).toContain('work = NULL');
    expect(wait.values).toContain(360);
  });

  it('refuses stored JSON with a score key at any depth, and frame hashes that are not 3 to 12 sha256', async () => {
    const { runs, calls } = fake();
    for (const bad of [{ draft: { boxes: [{ score: 1 }] } }, { frame: { Score: 2 } }, { buildReport: { review: { score: 80 } } }, { checks: [{ code: 'X', score: 0.5 }] }]) {
      await expect(runs.recordVersion(claimed(), version(bad as Partial<NewVersion>))).rejects.toMatchObject({ code: 'SCORE_KEY' });
    }
    for (const frameShas of [[SHA, SHA], Array.from({ length: 13 }, () => SHA), [SHA, SHA, 'abc']]) {
      await expect(runs.recordVersion(claimed(), version({ frameShas }))).rejects.toMatchObject({ code: 'INPUT_INVALID' });
    }
    expect(calls).toHaveLength(0);
  });

  it('a finished round needs the round\'s version READY and closes the open questions of earlier versions', async () => {
    const { runs, calls } = fake(() => [{ version_id: VERSION }]);
    expect(await runs.finishRound(claimed({ step: 'RENDER' }))).toBe(VERSION);
    const text = calls[0]!.text;
    expect(text).toContain("SET status = 'READY', step = 'READY', failure_code = NULL");
    expect(text).toContain("v.round_id = r.round_id AND v.status = 'READY'");
    expect(text).toContain("q.status = 'OPEN' AND q.version_id IS DISTINCT FROM done.version_id");
  });

  it('versions are read newest first by n, never with their draft, frame or build report, and say when their files are purged', async () => {
    const { runs, calls } = fake();
    await runs.versionsOfRunUnscoped(RUN);
    await runs.versionsForVendor('v1', RUN);
    await runs.versionsOfProductForVendor('v1', 'p1', 20);
    await runs.acceptedVersions(20, new Date(5));
    await runs.acceptedVersions(20);
    expect(calls[0]!.text).toMatch(/ORDER BY v\.n DESC$/);
    expect(calls[1]!.text).toContain('WHERE v.run_id = $1 AND r.vendor_id = $2 ORDER BY v.n DESC');
    expect(calls[2]!.text).toContain('WHERE r.product_id = $1 AND r.vendor_id = $2 ORDER BY r.created_at DESC, r.id DESC, v.n DESC');
    for (const call of calls) {
      // Review of part 8: of the frame record exactly one closed value is read (`ranAs`), never the record; OC-17 A5 review (3):
      // of the build report only the revision's one closed flag.
      expect(call.text.replace("(v.frame ->> 'ranAs') AS frame_ran_as", '').replace("(v.build_report -> 'revision' ->> 'unnamedDrift') AS unnamed_drift", '')).not.toMatch(/v\.draft|v\.frame\b|v\.build_report/);
      expect(call.text).toContain("(v.frame ->> 'ranAs') AS frame_ran_as");
      expect(call.text).toContain('(r.purged_at IS NOT NULL) AS files_purged');
    }
    // Only the runner reads a whole version, and only of its own run.
    await runs.versionForRunner(RUN, VERSION);
    expect(calls.at(-1)!.text).toContain('v.draft, v.frame, v.build_report, v.frame_shas, v.validation, v.script FROM photo_model_versions v JOIN photo_model_runs r ON r.id = v.run_id WHERE v.id = $1 AND v.run_id = $2');
  });

  it('review M2: the version is made under a lock on the held run at its step, and a run that cannot be moved rolls the version back', async () => {
    const lost = fake();
    expect(await lost.runs.recordVersion(claimed(), version())).toBeNull();
    expect(lost.calls).toHaveLength(1);
    expect(guardOf(lost.calls[0]!.text)).toBe(`SELECT id FROM photo_model_runs WHERE ${HELD} AND step = $ FOR UPDATE`);
    expect(lost.calls[0]!.values).toEqual([RUN, 'token-1', 'BUILD']);
    const stuck = fake((call) => {
      if (call.text.includes('FOR UPDATE')) return [{ id: RUN }];
      if (call.text.startsWith('INSERT INTO photo_model_versions')) return [{ id: call.values[0], n: 1 }];
      return call.text.startsWith('UPDATE photo_model_runs') ? 0 : undefined;
    });
    await expect(stuck.runs.recordVersion(claimed(), version())).rejects.toMatchObject({ code: 'INPUT_INVALID' });
    expect(stuck.calls.at(-1)!.text).toMatch(/WHERE id = \$2 AND lease_token = \$3 AND status = 'RUNNING' AND step = \$4$/);
  });
});

describe('PhotoModelRunStore: ends and the purge', () => {
  it('a failed round goes READY when a rendered version stands, else FAILED and due for the purge; a RENDERING version is ended', async () => {
    // OC-17 B4: the statement returns the ended rounds (for the refund), so one row is one failed round.
    const { runs, calls } = fake(() => [{ id: RUN, vendor_id: 'v1', round_id: 'round-1', refund: false }]);
    expect(await runs.failRound(claimed(), 'WORKER_TIMEOUT')).toBe(true);
    expect(await fake().runs.failRound(claimed(), 'WORKER_TIMEOUT')).toBe(false);
    const text = calls[0]!.text;
    expect(text).toContain("WHEN EXISTS (SELECT 1 FROM photo_model_versions v WHERE v.run_id = r.id AND v.status = 'READY') THEN 'READY' ELSE 'FAILED' END AS status");
    // Review of part 9: an accepted run in review goes back to ACCEPTED; a round that started no paid call is given back.
    // Part 10: an accepted asset still in process-asset counts as on its way to review, like one in review or approved.
    expect(text).toContain("WHERE v.run_id = r.id AND v.accepted_at IS NOT NULL AND (a.status IN ('PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW') OR a.status = 'VALIDATED')) THEN 'ACCEPTED'");
    expect(text).toContain("rounds_used = CASE WHEN target.done_version IS NULL AND r.round_origin IN ('CORRECTION', 'ANSWER', 'PHOTOS_ADDED') AND jsonb_array_length(r.round_tasks) = 0 AND r.round_calls = 0 THEN GREATEST(r.rounds_used - 1, r.rounds_forgiven) ELSE r.rounds_used END");
    expect(text).toContain("SET status = 'FAILED', failure_code = $3, rendered_at = now() FROM target WHERE v.run_id = target.id AND v.status = 'RENDERING'");
    expect(text).toContain("finished_at = CASE WHEN target.status = 'FAILED' THEN now() END");
    expect(text).toContain("purge_due_at = CASE WHEN target.status = 'FAILED' THEN LEAST(r.purge_due_at, date_trunc('milliseconds', now())) ELSE r.purge_due_at END");
    expect(calls[0]!.values).toEqual([RUN, 'token-1', 'WORKER_TIMEOUT', 'WORKER_TIMEOUT']);
  });

  it('review M5: a failed round closes its own version\'s questions, gives the vendor\'s answers back, and finishes instead when its version is READY', async () => {
    const { runs, calls } = fake();
    await runs.failRound(claimed(), 'RENDER_FAILED');
    const text = calls[0]!.text;
    expect(text).toContain("(SELECT v.id FROM photo_model_versions v WHERE v.run_id = r.id AND v.round_id = r.round_id AND v.status = 'READY') AS done_version");
    // The failed version's open questions are closed ...
    expect(text).toContain('(target.done_version IS NULL AND q.version_id IN (SELECT v.id FROM photo_model_versions v WHERE v.run_id = target.id AND v.round_id = target.round_id))');
    // ... the answers the round was queued with are open again ...
    expect(text).toContain("SET status = 'OPEN', answer = NULL, answered_at = NULL, answered_by_id = NULL, answer_round_id = NULL FROM target WHERE target.done_version IS NULL AND q.run_id = target.id AND q.status = 'ANSWERED' AND q.answer_round_id = target.round_id");
    // ... and a round whose version was rendered is finished as finishRound finishes it: earlier versions' questions closed, no code kept.
    expect(text).toContain('(target.done_version IS NOT NULL AND q.version_id IS DISTINCT FROM target.done_version)');
    expect(text).toContain('failure_code = CASE WHEN target.done_version IS NOT NULL THEN NULL ELSE $4 END');
  });

  it('a run that used its three claims of a step and is not held is INTERRUPTED', async () => {
    const { runs, calls } = fake(() => [{ id: RUN, vendor_id: 'v1', round_id: 'r1', refund: true }, { id: 'run-2', vendor_id: null, round_id: 'r2', refund: true }]);
    expect(await runs.failInterrupted()).toBe(2);
    expect(calls[0]!.text).toContain("r.attempts >= 3 AND ((r.status = 'RUNNING' AND r.lease_until < now()) OR r.status = 'PENDING')");
    expect(calls[0]!.values).toEqual(['INTERRUPTED', 'INTERRUPTED']);
  });

  it('cancel ends live runs by id or by photo set and closes what was open; the vendor\'s cancel is scoped to the vendor', async () => {
    const { runs, calls, tx } = fake((call) => (call.kind === 'query' ? [{ id: RUN }] : undefined));
    expect(await runs.cancelUnscoped({ runId: RUN }, 'ADMIN')).toEqual([RUN]);
    expect(await runs.cancelUnscoped({ evidenceId: 'e1' }, 'SET_REPLACED', tx)).toEqual([RUN]);
    expect(await runs.cancelForVendor('v1', RUN)).toBe(true);
    expect(calls[0]!.text).toContain("SET status = 'CANCELLED', failure_code = $2, finished_at = now(), purge_due_at = LEAST(r.purge_due_at, date_trunc('milliseconds', now()))");
    expect(calls[0]!.text).toContain(`WHERE r.id = $1 AND r.status IN (${PHOTO_MODEL_LIVE_STATUSES.map((status) => `'${status}'`).join(', ')}) FOR UPDATE OF r`);
    expect(calls[1]!.text).toContain('WHERE r.evidence_id = $1 AND r.status IN');
    // Review of 82ad7418 (m8): the vendor's cancel asks again, in its own statement, that no accepted model of the run is on
    // its way, in review or approved; the system's cancels do not.
    expect(calls[2]!.text).toContain("WHERE r.id = $1 AND r.vendor_id = $2 AND NOT EXISTS (SELECT 1 FROM photo_model_versions gv JOIN assets_3d ga ON ga.id = gv.asset_id "
      + "WHERE gv.run_id = r.id AND (ga.status IN ('PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW') OR ga.status = 'VALIDATED')) AND r.status IN");
    expect(calls[0]!.text).not.toContain('NOT EXISTS (SELECT 1 FROM photo_model_versions gv');
    expect(calls[1]!.text).not.toContain('NOT EXISTS (SELECT 1 FROM photo_model_versions gv');
    expect(calls[2]!.values).toEqual([RUN, 'v1', 'CANCELLED_BY_VENDOR']);
    expect(calls[0]!.text).toContain("UPDATE photo_model_questions q SET status = 'CLOSED'");
    expect(calls[0]!.text).toContain("SET status = 'FAILED', failure_code = 'RUN_ENDED'");
    expect(await fake().runs.cancelForVendor('other', RUN)).toBe(false);
  });

  it('review of 82ad7418 (P2): the approve ends the run by id with MODEL_APPROVED, whatever the purge\'s due rule says, with the purge\'s own writes', async () => {
    const { runs, calls, tx } = fake(() => [{ id: RUN }]);
    expect(await runs.endAfterApproval(RUN, tx)).toBe(true);
    const text = calls[0]!.text;
    expect(text).toContain("WITH due AS (SELECT r.id, r.vendor_id, r.round_id, 'MODEL_APPROVED'::text AS reason, ");
    expect(text).toContain(`AS ran_out FROM photo_model_runs r WHERE r.id = $1 AND r.status IN (${PHOTO_MODEL_LIVE_STATUSES.map((status) => `'${status}'`).join(', ')}) FOR UPDATE OF r)`);
    expect(text).toContain("SET status = 'EXPIRED', failure_code = due.reason, finished_at = now()");
    expect(text).toContain("SET status = 'FAILED', failure_code = 'RUN_ENDED'");
    expect(text).toContain("UPDATE photo_model_questions q SET status = 'CLOSED'");
    expect(text).not.toContain('purge_due_at <= now()');
    const ended = fake(() => []);
    expect(await ended.runs.endAfterApproval(RUN, ended.tx)).toBe(false);
  });

  it('review B1, phase one: live runs whose files are due are ended as EXPIRED with the reason; no file is claimed', async () => {
    const { runs, calls } = fake(() => [{ id: RUN }]);
    expect(await runs.endDueRuns(50)).toEqual([{ id: RUN }]);
    const text = calls[0]!.text;
    expect(text).toContain('LIMIT $1 FOR UPDATE OF r SKIP LOCKED');
    expect(text).toContain('r.purge_due_at <= now() OR r.product_id IS NULL OR r.vendor_id IS NULL OR r.evidence_id IS NULL OR p.deleted_at IS NOT NULL OR e.purged_at IS NOT NULL OR e.expires_at <= now()');
    expect(text).toContain("SET status = 'EXPIRED', failure_code = due.reason, finished_at = now()");
    expect(text).toContain("'PRODUCT_GONE'");
    expect(text).toContain("'EVIDENCE_GONE'");
    expect(text).not.toContain('purge_lease_until');
  });

  it('review B1, phase two: only ended runs whose end is older than the grace are claimed for deletion (30 minutes unless told otherwise)', async () => {
    const { runs, calls } = fake(() => [{ id: RUN }]);
    expect(await runs.claimPurge(50)).toEqual([{ id: RUN }]);
    await runs.claimPurge(10, 3600);
    const text = calls[0]!.text;
    expect(text).toContain("r.status IN ('FAILED', 'CANCELLED', 'EXPIRED') AND r.purged_at IS NULL AND (r.purge_lease_until IS NULL OR r.purge_lease_until < now())");
    expect(text).toContain("r.finished_at <= now() - ($1::int * interval '1 second')");
    expect(text).toContain('FOR UPDATE OF r SKIP LOCKED');
    expect(text).toContain("purge_lease_until = now() + interval '300 seconds', purge_attempt_at = clock_timestamp()");
    expect(text).not.toMatch(/'PENDING'|'RUNNING'|'READY'/);
    expect(calls[0]!.values).toEqual([PHOTO_MODEL_PURGE_GRACE_SECONDS, 50]);
    // Part 3c: above a render job's whole deadline (1500 s), with room for an upload.
    expect(PHOTO_MODEL_PURGE_GRACE_SECONDS).toBe(1800);
    expect(calls[1]!.values).toEqual([3600, 10]);
    // Review of part 3c, minor 4: a grace below a render job's deadline is refused before any statement, since a job may
    // upload until then; the deadline itself is the smallest grace taken, and the default has a margin over it.
    expect(PHOTO_MODEL_RENDER_DEADLINE_SECONDS).toBe(1500);
    expect(PHOTO_MODEL_PURGE_GRACE_SECONDS).toBeGreaterThanOrEqual(PHOTO_MODEL_RENDER_DEADLINE_SECONDS + 120);
    for (const grace of [-1, 0, 600, 1200, PHOTO_MODEL_RENDER_DEADLINE_SECONDS - 1, 1500.5, Number.NaN]) {
      await expect(runs.claimPurge(10, grace)).rejects.toMatchObject({ code: 'INPUT_INVALID' });
    }
    expect(calls).toHaveLength(2);
    await runs.claimPurge(10, PHOTO_MODEL_RENDER_DEADLINE_SECONDS);
    expect(calls[2]!.values).toEqual([1500, 10]);
  });

  it('part 3c: the worker asks whether the run still waits for its job before it uploads', async () => {
    const { runs, calls } = fake((call) => (call.kind === 'query' ? [{ id: RUN }] : undefined));
    expect(await runs.workerMayWrite({ runId: RUN, step: 'RENDER', tries: 2 })).toBe(true);
    expect(calls[0]!.text).toContain("WHERE id = $1 AND status = 'WAITING_WORKER' AND step = $2 AND worker_tries = $3::int AND worker_result_at IS NULL");
    expect(await fake().runs.workerMayWrite({ runId: RUN, step: 'RENDER', tries: 2 })).toBe(false);
  });

  it('the texts of a run go once its product has been deleted for 30 days', async () => {
    const { runs, calls } = fake(() => 3);
    expect(await runs.deleteRunsOfDeletedProducts()).toBe(3);
    expect(calls[0]!.text).toContain("WHERE p.id = r.product_id AND r.purged_at IS NOT NULL AND p.deleted_at < now() - ($1::int * interval '1 day')");
    expect(calls[0]!.values).toEqual([30]);
  });

  it('a purged run keeps its row while it has a product, and is deleted when it has none', async () => {
    const orphan = fake((call) => (call.text.startsWith('DELETE') ? 1 : 0));
    expect(await orphan.runs.markPurged(RUN)).toBe('DELETED');
    expect(orphan.calls[0]!.text).toContain("purged_at IS NULL AND status IN ('FAILED', 'CANCELLED', 'EXPIRED') AND product_id IS NULL");
    const kept = fake((call) => (call.text.startsWith('DELETE') ? 0 : 1));
    expect(await kept.runs.markPurged(RUN)).toBe('KEPT');
    expect(kept.calls[1]!.text).toContain('SET purged_at = now(), purge_lease_until = NULL');
    expect(await fake(() => 0).runs.markPurged(RUN)).toBeNull();
  });

  it('usage sums rounds and ledger spend over every run of the product, less what a reset forgave', async () => {
    const { runs, calls } = fake((call) => (call.text.includes('AS spent') ? [{ rounds: 4, spent: '9007199254740993' }] : undefined));
    expect(await runs.productUsage('p1')).toEqual({ roundsUsed: 4, spentMicroUsd: 9007199254740993n });
    expect(calls[0]!.text).toContain('sum(r.rounds_used - r.rounds_forgiven)');
    expect(calls[0]!.text).toContain('GREATEST(COALESCE(c.cost, 0) - r.spend_forgiven_micro_usd, 0)');
    // A ledger row without a cost is an answer that was not billed: it adds nothing.
    expect(calls[0]!.text).toContain('sum(COALESCE(a.cost_micro_usd, $1::bigint))');
    expect(calls[0]!.values).toEqual(['0', 'p1']);
    await runs.runSpend(RUN);
    expect(calls[1]!.values).toEqual([`pm-${RUN}`]);
    await runs.resetProductCaps('p1');
    expect(calls[2]!.text).toContain('SET rounds_forgiven = r.rounds_used');
    expect(await fake().runs.productUsage('p1')).toEqual({ roundsUsed: 0, spentMicroUsd: 0n });
  });

  it('the remaining reads', async () => {
    const { runs, calls } = fake();
    expect(await runs.liveRunOfProductUnscoped('p1')).toBeNull();
    await runs.liveRunOfProductUnscoped('p1', undefined, true);
    await runs.liveRunOfEvidenceUnscoped('e1', undefined, true);
    expect(await runs.hasAssetInReview(RUN)).toBe(false);
    expect(await runs.latestRunForVendor('v1', 'p1')).toBeNull();
    expect(await runs.runOfAcceptedAsset('a1')).toBeNull();
    expect(await runs.purgeOverdueCount()).toBe(0);
    expect(await runs.liveRunForVendor('v1', 'p1')).toBeNull();
    expect(calls[1]!.text).toMatch(/FOR UPDATE$/);
    // Part 10: in review includes an accepted asset that process-asset still works on.
    expect(calls[3]!.text).toContain("a.status IN ('PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW')");
    expect(calls[4]!.text).toContain('WHERE r.vendor_id = $1 AND r.product_id = $2');
    // Review of part 10 (minor 1): through the asset's own accept row, with whether the version still names it.
    expect(calls[5]!.text).toContain('FROM photo_model_accepts p JOIN photo_model_runs r ON r.id = p.run_id');
    expect(calls[5]!.text).toContain('(v.asset_id IS NOT DISTINCT FROM p.asset_id) AS linked');
    expect(calls[5]!.text).toContain('WHERE p.asset_id = $1');
    // Without an accept row (none here), the version that names the asset (db-check of the review).
    expect(calls[6]!.text).toContain('FROM photo_model_versions v JOIN photo_model_runs r ON r.id = v.run_id WHERE v.asset_id = $1');
    expect(calls[8]!.text).toContain('WHERE r.vendor_id = $1 AND r.product_id = $2 AND r.status IN');
    for (const call of calls) expect(call.text).not.toMatch(/\bwork\b|draft|build_report/);
  });
});

describe('PhotoModelRoundStore.queueRound', () => {
  const point = { text: 'Ayaklar daha ince', photo: null, render: { versionId: VERSION, view: 'front' as const, rect: { x: 0, y: 0, w: 0.5, h: 0.5 } }, counts: { LEGS: 3 } };
  const correction = { origin: 'CORRECTION' as const, layer: 'PARTS' as const, baseVersionId: VERSION, points: [point, { ...point, render: null, counts: null }] };
  const answers = (over: { status?: string | null; rounds?: number; spent?: string; ready?: number; open?: unknown[]; queued?: number; due?: boolean; inReview?: boolean } = {}): Respond => (call) => {
    if (call.text.startsWith('SELECT r.product_id, r.status')) return over.status === null ? [] : [{ product_id: 'p1', status: over.status ?? 'READY', due: over.due ?? false }];
    if (call.text.includes('JOIN assets_3d a ON a.id = v.asset_id')) return over.inReview ? [{ id: VERSION }] : [];
    if (call.text.includes('AS spent')) return [{ rounds: over.rounds ?? 0, spent: over.spent ?? '0' }];
    if (call.text.startsWith('SELECT id FROM photo_model_versions')) return Array.from({ length: over.ready ?? 1 }, () => ({ id: VERSION }));
    if (call.text.startsWith('SELECT id, kind, options')) return over.open ?? [];
    if (call.text.startsWith('UPDATE photo_model_runs')) return over.queued ?? 1;
    return undefined;
  };
  const input = { vendorId: 'v1', runId: RUN, createdById: 'u1', caps, round: correction };
  const wrote = (calls: Call[]) => calls.some((call) => call.kind === 'execute' && !call.text.includes('pg_advisory_xact_lock'));

  it.each(['PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'FAILED', 'CANCELLED', 'EXPIRED', null])('a run that is %s is not idle: nothing is written', async (status) => {
    const { rounds, calls } = fake(answers({ status }));
    expect(await rounds.queueRound(input)).toEqual({ kind: 'NOT_IDLE', status });
    expect(calls[0]!.text).toMatch(/WHERE r\.id = \$1 AND r\.vendor_id = \$2 FOR UPDATE OF r$/);
    expect(calls[0]!.values).toEqual([RUN, 'v1']);
    expect(wrote(calls)).toBe(false);
  });

  it('minor 2: a run whose files are already due takes no round', async () => {
    const { rounds, calls } = fake(answers({ due: true }));
    expect(await rounds.queueRound(input)).toEqual({ kind: 'RUN_ENDING' });
    expect(calls[0]!.text).toContain('e.expires_at <= now()) AS due');
    expect(calls).toHaveLength(1);
  });

  it('the product\'s caps over all runs stop a round before anything is written', async () => {
    const rounds6 = fake(answers({ rounds: 6 }));
    expect(await rounds6.rounds.queueRound(input)).toEqual({ kind: 'CAPPED', reason: 'ROUNDS' });
    const spent = fake(answers({ spent: '5340001' }));
    expect(await spent.rounds.queueRound(input)).toEqual({ kind: 'CAPPED', reason: 'SPEND' });
    expect(wrote(rounds6.calls) || wrote(spent.calls)).toBe(false);
  });

  it('the base and every marked render must be rendered versions of this run', async () => {
    expect(await fake(answers({ ready: 0 })).rounds.queueRound(input)).toEqual({ kind: 'BASE_INVALID' });
    const otherVersion = '0198a7c2-7777-7222-8333-444455556666';
    const marks = fake((call) => (call.text.startsWith('SELECT id FROM photo_model_versions') && call.values.includes(otherVersion) ? [] : answers()(call)));
    const marked = { ...correction, points: [{ ...point, render: { ...point.render, versionId: otherVersion } }] };
    expect(await marks.rounds.queueRound({ ...input, round: marked })).toEqual({ kind: 'MARK_INVALID' });
    expect(wrote(marks.calls)).toBe(false);
    expect(marks.calls.find((call) => call.text.startsWith('SELECT id FROM photo_model_versions'))!.text).toContain("WHERE run_id = $1 AND status = 'READY' AND id IN ($2)");
  });

  it('review of part 9, M5: a run whose accepted model is in review takes no round, asked under the run\'s lock; nothing is written', async () => {
    for (const status of ['READY', 'ACCEPTED']) {
      const { rounds, calls } = fake(answers({ status, inReview: true }));
      expect(await rounds.queueRound(input)).toEqual({ kind: 'IN_REVIEW' });
      expect(calls[1]!.text).toContain("a.status IN ('PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW')");
      expect(wrote(calls)).toBe(false);
    }
  });

  it('a correction from READY or ACCEPTED fills the run\'s one round slot, counts a round and stores its points in order', async () => {
    for (const status of ['READY', 'ACCEPTED']) {
      const { rounds, calls } = fake(answers({ status }));
      const outcome = await rounds.queueRound(input);
      expect(outcome.kind).toBe('QUEUED');
      const update = calls.find((call) => call.text.startsWith('UPDATE photo_model_runs'))!;
      expect(update.text).toContain("SET status = 'PENDING', step = $1, round_id = $2, round_origin = $3, round_layer = $4, round_base_version_id = $5");
      expect(update.text).toContain('rounds_used = rounds_used + 1');
      expect(update.text).toContain("WHERE id = $6 AND status IN ('READY', 'ACCEPTED')");
      expect(update.values).toEqual(['PREPARE', outcome.kind === 'QUEUED' ? outcome.roundId : '', 'CORRECTION', 'PARTS', VERSION, RUN]);
      const points = calls.filter((call) => call.text.startsWith('INSERT INTO photo_model_corrections'));
      expect(points.map((call) => call.values[4])).toEqual([0, 1]);
      expect(points[0]!.values).toEqual(expect.arrayContaining([RUN, update.values[1], VERSION, 'PARTS', 'Ayaklar daha ince', JSON.stringify(point.render), '{"LEGS":3}', 'u1']));
      expect(points[1]!.values.slice(7, 10)).toEqual([null, null, null]);
    }
  });

  it('two requests at once: the one that finds the run no longer idle at its write queues nothing', async () => {
    const { rounds, calls } = fake(answers({ queued: 0 }));
    expect(await rounds.queueRound(input)).toEqual({ kind: 'NOT_IDLE', status: 'READY' });
    expect(calls.some((call) => call.text.startsWith('INSERT'))).toBe(false);
  });

  it('a correction is 1 to 5 points of one layer, without a score key', async () => {
    const { rounds, calls } = fake(answers());
    await expect(rounds.queueRound({ ...input, round: { ...correction, points: [] } })).rejects.toMatchObject({ code: 'INPUT_INVALID' });
    await expect(rounds.queueRound({ ...input, round: { ...correction, points: Array.from({ length: 6 }, () => point) } })).rejects.toMatchObject({ code: 'INPUT_INVALID' });
    await expect(rounds.queueRound({ ...input, round: { ...correction, layer: 'DETAIL' as never } })).rejects.toMatchObject({ code: 'INPUT_INVALID' });
    await expect(rounds.queueRound({ ...input, round: { ...correction, points: [{ ...point, counts: { score: 9 } as never }] } })).rejects.toMatchObject({ code: 'SCORE_KEY' });
    expect(calls).toHaveLength(0);
  });

  it('the answers of one sitting are one round: each must be an open question of the base version and fit its kind', async () => {
    const open = [{ id: QUESTION, kind: 'COUNT', options: [] }];
    const round = { origin: 'ANSWER' as const, baseVersionId: VERSION, answers: [{ questionId: QUESTION, answer: { count: 4 } }] };
    const good = fake(answers({ open }));
    const outcome = await good.rounds.queueRound({ ...input, round });
    expect(outcome.kind).toBe('QUEUED');
    expect(good.calls.find((call) => call.text.startsWith('SELECT id, kind, options'))!.text).toContain("version_id = $2 AND status = 'OPEN' AND id IN ($3) FOR UPDATE");
    const answered = good.calls.at(-1)!;
    expect(answered.text).toContain("SET status = 'ANSWERED', answer = $1::jsonb, answered_at = now(), answered_by_id = $2, answer_round_id = $3");
    expect(answered.values).toEqual(['{"count":4}', 'u1', outcome.kind === 'QUEUED' ? outcome.roundId : '', QUESTION, RUN]);
    expect(good.calls.find((call) => call.text.startsWith('UPDATE photo_model_runs'))!.values.slice(2, 4)).toEqual(['ANSWER', null]);

    for (const bad of [
      { ...round, answers: [] }, { ...round, answers: [{ questionId: QUESTION, answer: { yes: true } }] },
      { ...round, answers: [{ questionId: 'unknown', answer: { count: 1 } }] }, { ...round, answers: [round.answers[0]!, round.answers[0]!] },
    ]) {
      const { rounds, calls } = fake(answers({ open }));
      expect(await rounds.queueRound({ ...input, round: bad })).toEqual({ kind: 'ANSWERS_INVALID' });
      expect(wrote(calls)).toBe(false);
    }
  });

  it('added photos are a round of their own, queued in the caller\'s transaction', async () => {
    const outer = fake(answers());
    const inner = fake(answers());
    const outcome = await outer.rounds.queueRound({ ...input, round: { origin: 'PHOTOS_ADDED', baseVersionId: VERSION } }, inner.tx);
    expect(outcome.kind).toBe('QUEUED');
    expect(outer.calls).toHaveLength(0);
    expect(inner.calls.find((call) => call.text.startsWith('UPDATE photo_model_runs'))!.values.slice(2, 4)).toEqual(['PHOTOS_ADDED', null]);
    expect(inner.calls.some((call) => call.text.startsWith('INSERT'))).toBe(false);
  });

  it('the reads: the vendor\'s are scoped to the vendor; the unscoped ones say so in their names', async () => {
    const { rounds, calls } = fake();
    expect(await rounds.correctionsForVendor('v1', RUN)).toEqual([]);
    expect(await rounds.correctionsOfRunUnscoped(RUN)).toEqual([]);
    expect(await rounds.correctionsOfRound(RUN, 'round-1')).toEqual([]);
    expect(await rounds.questionsForVendor('v1', RUN, 'OPEN')).toEqual([]);
    expect(await rounds.questionsOfRunUnscoped(RUN)).toEqual([]);
    expect(await rounds.answersOfRound(RUN, 'round-1')).toEqual([]);
    expect(calls[0]!.text).toContain('WHERE c.run_id = $1 AND r.vendor_id = $2 ORDER BY c.created_at, c.round_id, c.position');
    expect(calls[1]!.text).toContain('WHERE c.run_id = $1 ORDER BY');
    expect(calls[2]!.text).toContain('WHERE c.run_id = $1 AND c.round_id = $2 ORDER BY');
    expect(calls[3]!.text).toContain('WHERE q.run_id = $1 AND r.vendor_id = $2 AND q.status = $3 ORDER BY q.created_at, q.version_id NULLS FIRST, q.position');
    expect(calls[4]!.text).toContain('WHERE q.run_id = $1 ORDER BY');
    expect(calls[5]!.text).toContain('WHERE q.run_id = $1 AND q.answer_round_id = $2 AND q.status = $3');
  });

});

describe('PhotoModelRunStore: part 10, accept and the admin\'s decisions', () => {
  const runDb = (over: Record<string, unknown> = {}) => ({
    id: RUN, product_id: 'p1', vendor_id: 'v1', evidence_id: 'e1', scan_asset_id: null, status: 'READY', step: 'READY', failure_code: null, round_origin: null,
    round_layer: null, round_id: null, rounds_used: 0, resume_at: null, purge_due_at: new Date(), purged_at: null, created_at: new Date(), finished_at: null, due: false, ...over,
  });
  const versionDb = (over: Record<string, unknown> = {}) => ({
    id: VERSION, run_id: RUN, n: 1, round_id: 'round-1', parent_version_id: null, origin: 'FIRST', layer: null, status: 'READY', failure_code: null, checks: [],
    frame_count: 3, glb_key: photoModelGlbKey(RUN, 1, SHA), renders: null, asset_id: null, accepted_at: null, accepted_by_id: null, acceptance: null,
    created_at: new Date(), rendered_at: new Date(), files_purged: false, ...over,
  });
  const lockAnswers = (over: { run?: Record<string, unknown> | null; inReview?: boolean; version?: Record<string, unknown> | null } = {}): Respond => (call) => {
    if (call.text.includes('FROM photo_model_runs r LEFT JOIN products p')) return over.run === null ? [] : [runDb(over.run)];
    if (call.text.startsWith('SELECT v.id FROM photo_model_versions v JOIN assets_3d a')) return over.inReview ? [{ id: VERSION }] : [];
    if (call.text.includes('WHERE v.id = $1 AND v.run_id = $2')) return over.version === null ? [] : [versionDb(over.version)];
    return undefined;
  };
  const input = { vendorId: 'v1', productId: 'p1', versionId: VERSION };

  it('lockForAccept: the vendor\'s live run FOR UPDATE with its due flag, then the review gate, then the version; each refusal by name', async () => {
    const ok = fake(lockAnswers());
    const outcome = await ok.runs.lockForAccept(input, ok.tx);
    expect(outcome.kind).toBe('OK');
    expect(ok.calls[0]!.text).toContain('WHERE r.product_id = $1 AND r.vendor_id = $2 AND r.status IN');
    expect(ok.calls[0]!.text).toMatch(/FOR UPDATE OF r$/);
    expect(ok.calls[0]!.text).toContain('r.purge_due_at <= now()');
    for (const [over, kind] of [
      [{ run: null }, 'NO_RUN'], [{ run: { status: 'PENDING', step: 'PREPARE' } }, 'WORKING'], [{ run: { status: 'WAITING_WORKER', step: 'RENDER' } }, 'WORKING'],
      [{ run: { due: true } }, 'RUN_ENDING'], [{ inReview: true }, 'IN_REVIEW'], [{ version: null }, 'VERSION_UNKNOWN'],
      [{ version: { status: 'RENDERING', rendered_at: null } }, 'VERSION_UNAVAILABLE'], [{ version: { files_purged: true } }, 'VERSION_UNAVAILABLE'],
      [{ version: { glb_key: null } }, 'VERSION_UNAVAILABLE'], [{ version: { glb_key: photoModelGlbKey(VERSION, 1, SHA) } }, 'VERSION_UNAVAILABLE'],
    ] as const) {
      const f = fake(lockAnswers(over as never));
      expect((await f.runs.lockForAccept(input, f.tx)).kind, JSON.stringify(over)).toBe(kind);
    }
    // ACCEPTED (an earlier asset rejected or failed in the pipeline) is idle too.
    const again = fake(lockAnswers({ run: { status: 'ACCEPTED' } }));
    expect((await again.runs.lockForAccept(input, again.tx)).kind).toBe('OK');
  });

  it('recordAccept: clears an earlier accept only when its asset is rejected, failed or gone; writes the four fields once; READY or ACCEPTED -> ACCEPTED', async () => {
    const { runs, calls, tx } = fake();
    await runs.recordAccept({ runId: RUN, versionId: VERSION, assetId: 'a1', acceptedById: 'u1', acceptance: { schemaVersion: 1, fails: [] } }, tx);
    expect(calls.map((call) => call.kind)).toEqual(['execute', 'execute', 'execute']);
    expect(calls[0]!.text).toContain('SET asset_id = NULL, accepted_at = NULL, accepted_by_id = NULL, acceptance = NULL');
    expect(calls[0]!.text).toContain("AND NOT EXISTS (SELECT 1 FROM assets_3d a WHERE a.id = v.asset_id AND a.status NOT IN ('REJECTED', 'FAILED'))");
    expect(calls[1]!.text).toMatch(/WHERE id = \$\d AND run_id = \$\d AND status = 'READY' AND accepted_at IS NULL$/);
    expect(calls[1]!.values.slice(0, 3)).toEqual(['a1', 'u1', JSON.stringify({ schemaVersion: 1, fails: [] })]);
    // The last failed round's code stays on the row: the round history says why it failed (`rounds[].reason`).
    expect(calls[2]!.text).toContain("SET status = 'ACCEPTED' WHERE id = $1 AND status IN ('READY', 'ACCEPTED')");
  });

  it('recordAccept throws (the caller rolls back, asset included) when the version or the run was not written; a score key is refused before any statement', async () => {
    const version = fake((call) => (call.text.startsWith('UPDATE photo_model_versions SET asset_id = $1') ? 0 : undefined));
    await expect(version.runs.recordAccept({ runId: RUN, versionId: VERSION, assetId: 'a1', acceptedById: 'u1', acceptance: {} }, version.tx)).rejects.toThrow(PhotoModelStoreError);
    const run = fake((call) => (call.text.startsWith("UPDATE photo_model_runs SET status = 'ACCEPTED'") ? 0 : undefined));
    await expect(run.runs.recordAccept({ runId: RUN, versionId: VERSION, assetId: 'a1', acceptedById: 'u1', acceptance: {} }, run.tx)).rejects.toThrow(PhotoModelStoreError);
    const scored = fake();
    await expect(scored.runs.recordAccept({ runId: RUN, versionId: VERSION, assetId: 'a1', acceptedById: 'u1', acceptance: { nested: { score: 1 } } }, scored.tx)).rejects.toThrow(/SCORE_KEY/);
    expect(scored.calls).toEqual([]);
  });

  it('readyAfterRejection: ACCEPTED -> READY only for the run of that asset and only while no other accepted asset of it is on its way or approved', async () => {
    const { runs, calls, tx } = fake((call) => (call.text.startsWith("UPDATE photo_model_runs r SET status = 'READY'") ? [{ id: RUN }] : undefined));
    expect(await runs.readyAfterRejection('a1', tx)).toBe(RUN);
    expect(calls[0]!.text).toContain("WHERE v.asset_id = $1 AND r.id = v.run_id AND r.status = 'ACCEPTED'");
    expect(calls[0]!.text).toContain("(a.status IN ('PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW') OR a.status = 'VALIDATED')");
    expect(await fake().runs.readyAfterRejection('a1', fake().tx)).toBeNull();
  });

  it('photoSetOfAcceptedAsset and filesDueAt read through the version that names the asset, and the run\'s set', async () => {
    const { runs, calls, tx } = fake((call) => (call.text.includes('evidence_id FROM') ? [{ evidence_id: 'e1' }] : call.text.includes('LEAST(') ? [{ due: new Date(5) }] : undefined));
    expect(await runs.photoSetOfAcceptedAsset('a1', tx)).toBe('e1');
    expect(calls[0]!.text).toContain('WHERE v.asset_id = $1');
    expect(await runs.filesDueAt(RUN)).toEqual(new Date(5));
    expect(calls[1]!.text).toContain('LEAST(r.purge_due_at, e.expires_at)');
    expect(await fake().runs.photoSetOfAcceptedAsset('a1', fake().tx)).toBeNull();
  });
});

describe('OC-17 part A1: the engine, the DETAILED steps and the call counter', () => {
  const detailed = (over: Partial<ClaimedRun> = {}): ClaimedRun => claimed({ engine: 'DETAILED', step: 'AGENT', roundTasks: [], ...over });
  const SINCE = new Date('2026-12-14T10:00:00.000Z');
  const budget = { cap: 24, roundBudgetMicroUsd: 1_200_000n, roundStartedAt: SINCE, caps };
  /** Answers the round's ledger sum, the product's usage and the counting UPDATE. */
  const ledger = (over: { round?: string; product?: string; counted?: number | null } = {}): Respond => (call) => {
    if (call.text.includes('a.created_at >=')) return [{ spent: over.round ?? '0' }];
    if (call.text.includes('AS rounds')) return [{ rounds: 0, spent: over.product ?? '0' }];
    if (call.text.includes('SET round_calls = round_calls + 1')) return over.counted === null ? [] : [{ round_calls: over.counted ?? 1 }];
    return undefined;
  };

  it('enrol: FAST unless told otherwise; the engine is written on the row and the spend cap holds back the engine\'s reserve', async () => {
    const answers = (spent: string): Respond => (call) => {
      if (call.text.startsWith('SELECT id FROM products')) return [{ id: 'p1' }];
      if (call.text.includes('AS vendor')) return [{ vendor: 0, product: 0 }];
      if (call.text.includes('AS spent')) return [{ rounds: 0, spent }];
      if (call.text.startsWith('INSERT INTO photo_model_runs')) return [{ id: call.values[0] }];
      return undefined;
    };
    const insertOf = (calls: Call[]) => calls.find((call) => call.text.startsWith('INSERT INTO photo_model_runs'));
    const fast = fake(answers('0'));
    expect((await fast.runs.enrol(enrolInput)).kind).toBe('INSERTED');
    expect(insertOf(fast.calls)!.text).toContain('status, step, engine, prompt_version, operation_id');
    expect(insertOf(fast.calls)!.values).toContain('FAST');
    expect(insertOf(fast.calls)!.values).not.toContain('DETAILED');
    const agent = fake(answers('0'));
    expect((await agent.runs.enrol({ ...enrolInput, engine: 'DETAILED', promptVersion: 'sc-1' })).kind).toBe('INSERTED');
    expect(insertOf(agent.calls)!.values).toContain('DETAILED');
    expect(insertOf(agent.calls)!.values).not.toContain('FAST');
    // OC-21 B: the material hint is written with the row (null without one).
    expect(insertOf(agent.calls)!.text).toContain('created_at, material_hint)');
    expect(insertOf(agent.calls)!.values).toContain(null);
    const hinted = fake(answers('0'));
    await hinted.runs.enrol({ ...enrolInput, engine: 'DETAILED', promptVersion: 'sc-3', materialHint: 'ayak şampanya altını #CDB696' });
    expect(insertOf(hinted.calls)!.values).toContain('ayak şampanya altını #CDB696');
    // 5.18 USD is the last spend a DETAILED run starts at (the cap of 6 less 0.82); FAST still starts up to 5.34.
    for (const [spent, engine, kind] of [['2800000', 'DETAILED', 'INSERTED'], ['2800001', 'DETAILED', 'PRODUCT_CAPPED'], ['2800001', 'FAST', 'INSERTED'], ['5340001', 'FAST', 'PRODUCT_CAPPED']] as const) {
      expect([spent, engine, (await fake(answers(spent)).runs.enrol({ ...enrolInput, engine })).kind]).toEqual([spent, engine, kind]);
    }
  });

  it('the claim reads the engine and the call count; a row read without them is FAST with no calls', async () => {
    const row = {
      id: RUN, product_id: 'p1', vendor_id: 'v1', evidence_id: 'e1', scan_asset_id: null, step: 'AGENT', attempts: 1, round_id: 'round-1', round_origin: 'FIRST', round_layer: null,
      round_base_version_id: null, round_tasks: [], work: { phase: 'AGENT', seq: 3 }, scan_measure: null, worker_tries: 0, worker_done: false, worker_failure_code: null,
      deadline_passed: null, prompt_version: 'sc-1', operation_id: `pm-${RUN}`, purge_due_at: new Date(0), created_at: new Date(0),
    };
    const dbNow = new Date('2026-12-14T09:00:00.123Z');
    const { runs, calls } = fake(() => [{ ...row, engine: 'DETAILED', round_calls: 7, claimed_at: dbNow }]);
    // Review of A1: the claim's moment on the database's clock, for `work.roundStartedAt` (the ledger sum's lower bound).
    expect(await runs.claim()).toMatchObject({ engine: 'DETAILED', roundCalls: 7, step: 'AGENT', roundTasks: [], work: { phase: 'AGENT', seq: 3 }, claimedAt: dbNow });
    expect(calls[0]!.text).toContain("created_at, date_trunc('milliseconds', now()) AS claimed_at");
    expect(calls[0]!.text).toContain('RETURNING r.id, product_id, vendor_id, evidence_id, scan_asset_id, step, engine, round_calls, attempts');
    expect(await fake(() => [row]).runs.claim()).toMatchObject({ engine: 'FAST', roundCalls: 0, materialHint: null });
    // OC-21 B: the claim reads the run's material hint.
    expect(calls[0]!.text).toContain('AS claimed_at, material_hint');
    expect(await fake(() => [{ ...row, material_hint: '#CDB696' }]).runs.claim()).toMatchObject({ materialHint: '#CDB696' });
  });

  it('every way a round ends or starts sets the call count back to zero', async () => {
    const { runs, rounds, calls } = fake((call) => {
      if (call.text.includes('FOR UPDATE OF r')) return [{ product_id: 'p1', status: 'READY', due: false, engine: 'DETAILED' }];
      if (call.text.includes('AS rounds')) return [{ rounds: 0, spent: '0' }];
      if (call.text.startsWith('SELECT id FROM photo_model_versions')) return [{ id: VERSION }];
      if (call.text.startsWith('WITH done')) return [{ version_id: VERSION }];
      return undefined;
    });
    await runs.finishRound(claimed({ step: 'RENDER' }));
    await runs.failRound(claimed(), 'DRAFT_UNUSABLE');
    await runs.cancelUnscoped({ runId: RUN }, 'ADMIN');
    for (const call of calls.filter((entry) => /UPDATE photo_model_runs/.test(entry.text) && entry.text.includes('round_id = NULL'))) expect(call.text).toContain("round_tasks = '[]'::jsonb, round_calls = 0, work = NULL");
    expect(calls.filter((entry) => entry.text.includes('round_id = NULL')).length).toBeGreaterThanOrEqual(3);
    expect(await rounds.queueRound({ vendorId: 'v1', runId: RUN, createdById: 'u1', caps, round: { origin: 'PHOTOS_ADDED', baseVersionId: VERSION } })).toMatchObject({ kind: 'QUEUED' });
    expect(calls.find((call) => call.text.includes("SET status = 'PENDING', step = $1, round_id = $2"))!.text).toContain("round_tasks = '[]'::jsonb, round_calls = 0, work = NULL");
  });

  it('queueRound holds back the run\'s own engine\'s reserve under the product cap', async () => {
    const at = (engine: string | undefined, spent: string) => fake((call) => {
      if (call.text.includes('FOR UPDATE OF r')) return [{ product_id: 'p1', status: 'READY', due: false, engine }];
      if (call.text.includes('AS rounds')) return [{ rounds: 0, spent }];
      if (call.text.startsWith('SELECT id FROM photo_model_versions')) return [{ id: VERSION }];
      return undefined;
    }).rounds.queueRound({ vendorId: 'v1', runId: RUN, createdById: 'u1', caps, round: { origin: 'PHOTOS_ADDED', baseVersionId: VERSION } });
    // Part A5: a later round of a DETAILED run holds back the larger REVISE budget (1.60 USD; a first round A3's 3.20), so at
    // 6 USD it starts up to 4.40 USD spent.
    expect(await at('DETAILED', '4400000')).toMatchObject({ kind: 'QUEUED' });
    expect(await at('DETAILED', '4400001')).toEqual({ kind: 'CAPPED', reason: 'SPEND' });
    expect(await at('FAST', '4400001')).toMatchObject({ kind: 'QUEUED' });
    expect(await at(undefined, '5340000')).toMatchObject({ kind: 'QUEUED' });
  });

  it('a failed later round is given back only when it started no paid call of either kind: no task and no agent call', async () => {
    const { runs, calls } = fake();
    await runs.failRound(claimed({ engine: 'DETAILED', step: 'AGENT', roundTasks: [] }), 'DRAFT_UNUSABLE');
    // A DETAILED round's `round_tasks` is always empty: without the count a failed revision would never use up a round.
    expect(calls[0]!.text).toContain("AND r.round_origin IN ('CORRECTION', 'ANSWER', 'PHOTOS_ADDED') AND jsonb_array_length(r.round_tasks) = 0 AND r.round_calls = 0 THEN GREATEST(r.rounds_used - 1, r.rounds_forgiven) ELSE r.rounds_used END");
  });

  it('noteCall refuses a DETAILED run before any statement, and its statement names FAST', async () => {
    const agent = fake(() => [{ round_tasks: ['draft'] }]);
    expect(await agent.runs.noteCall(detailed({ step: 'DRAFT' }), 'FIRST', 'draft')).toEqual({ kind: 'REFUSED' });
    expect(await agent.runs.noteCall(detailed(), 'REVISE', 'revise', { retry: true, caps })).toEqual({ kind: 'REFUSED' });
    expect(agent.calls).toEqual([]);
    const fast = fake(() => [{ round_tasks: ['draft', 'fix'] }]);
    expect(await fast.runs.noteCall(claimed(), 'FIRST', 'fix')).toEqual({ kind: 'NOTED', started: ['draft', 'fix'] });
    expect(guardOf(fast.calls[0]!.text)).toContain(`WHERE ${HELD} AND engine = 'FAST' AND (CASE WHEN round_origin = 'FIRST'`);
  });

  it('part A2, the transcript\'s compare-and-set: saveWork, advance and a build\'s wait change the row only while work.seq and work.transcriptSha are the ones read', async () => {
    const { runs, calls } = fake((call) => (call.text.includes('AS wait_ms') ? [{ wait_ms: 1_794_000_000_000n }] : undefined));
    const SEQ_SHA = " AND (work ->> 'seq') IS NOT DISTINCT FROM $::text AND (work ->> 'transcriptSha') IS NOT DISTINCT FROM $::text";
    const CHECK = " AND (work #>> '{check,seq}') IS NOT DISTINCT FROM $::text AND (work #>> '{check,transcriptSha}') IS NOT DISTINCT FROM $::text";
    // Without a guard the statements are the ones FAST runs: nothing is added.
    await runs.saveWork(claimed(), { a: 1 });
    expect(calls[0]!.text).not.toContain('IS NOT DISTINCT FROM');
    await runs.advance(claimed({ step: 'DRAFT' }), 'BUILD', { a: 1 });
    expect(calls[1]!.text).not.toContain('IS NOT DISTINCT FROM');

    await runs.saveWork(detailed(), { seq: 4 }, { expect: { seq: 3, transcriptSha: SHA } });
    expect(guardOf(calls[2]!.text).endsWith('WHERE ' + HELD + SEQ_SHA)).toBe(true);
    expect(calls[2]!.values.slice(-2)).toEqual(['3', SHA]);
    // With `check`: the reviewer conversation's own two; `null` says none is under way.
    await runs.advance(detailed({ step: 'AGENT_CHECK' }), 'AGENT', { seq: 5 }, { seq: 4, transcriptSha: SHA, check: { seq: 2, transcriptSha: 'ef'.repeat(32) } });
    expect(guardOf(calls[3]!.text).endsWith('AND step = $' + SEQ_SHA + CHECK)).toBe(true);
    expect(calls[3]!.values.slice(-4)).toEqual(['4', SHA, '2', 'ef'.repeat(32)]);
    await runs.advance(detailed(), 'AGENT', { seq: 5 }, { seq: 0, transcriptSha: null, check: null });
    expect(calls[4]!.values.slice(-4)).toEqual(['0', null, null, null]);
    // A build's wait is decided from a transcript too: the wait starts only while the row still holds it.
    await runs.waitForWorker(detailed(), 'AGENT_BUILD', 180, { build: 2, work: { seq: 4 }, expect: { seq: 4, transcriptSha: SHA, check: null } });
    expect(guardOf(calls[5]!.text)).toContain('AND step = $' + SEQ_SHA + CHECK + ' RETURNING');
    // A row that moved on is "not written", as a lost lease is.
    const moved = fake(() => 0);
    expect(await moved.runs.saveWork(detailed(), { seq: 4 }, { expect: { seq: 3, transcriptSha: SHA } })).toBe(false);
    expect(await moved.runs.advance(detailed(), 'AGENT', { seq: 4 }, { seq: 3, transcriptSha: SHA })).toBe(false);
  });

  it('part A2 (spec §5.6b): the sculpt write-back\'s mirror matches the round, the try AND the wait itself, so a late result of build k-1 changes no row', async () => {
    const { runs, calls } = fake();
    expect(await runs.recordSculptResult({ runId: RUN, roundId: 'round-1', tries: 1, waitMs: 1_794_000_000_000 })).toBe(true);
    expect(calls[0]!.text).toBe(
      'UPDATE photo_model_runs SET worker_result_at = now(), worker_failure_code = $1 '
      + "WHERE id = $2 AND status = 'WAITING_WORKER' AND step = 'AGENT_BUILD' AND round_id = $3 AND worker_tries = $4::int "
      + 'AND worker_result_at IS NULL AND (EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint = $5::bigint');
    expect(calls[0]!.values).toEqual([null, RUN, 'round-1', 1, 1_794_000_000_000]);
    await runs.recordSculptResult({ runId: RUN, roundId: 'round-1', tries: 2, waitMs: 1_794_000_180_000, failureCode: 'SCULPT_UNAVAILABLE' });
    expect(calls[1]!.values).toEqual(['SCULPT_UNAVAILABLE', RUN, 'round-1', 2, 1_794_000_180_000]);
    await expect(runs.recordSculptResult({ runId: RUN, roundId: 'round-1', tries: 1, waitMs: 1, failureCode: 'not a code' })).rejects.toMatchObject({ code: 'CODE_INVALID' });
    // The wait of build k-1: the statement finds no row.
    expect(await fake(() => 0).runs.recordSculptResult({ runId: RUN, roundId: 'round-1', tries: 1, waitMs: 1_793_999_820_000 })).toBe(false);
  });

  it('noteAgentCall: the round budget, then the product cap, and only then the count, written before the call under the row\'s own bound', async () => {
    const { runs, calls } = fake(ledger({ round: '1199999', product: '5999999', counted: 8 }));
    expect(await runs.noteAgentCall(detailed({ roundCalls: 7 }), budget)).toEqual({ kind: 'NOTED', calls: 8 });
    expect(calls).toHaveLength(3);
    // 1. The round's spend: the ledger rows of this run's operation since the round started.
    expect(calls[0]!.text).toContain('FROM ai_calls a WHERE a.operation_id = $2 AND a.created_at >= $3::timestamptz');
    expect(calls[0]!.values.slice(1)).toEqual([`pm-${RUN}`, SINCE]);
    // 2. The product's spend over all of its runs.
    expect(calls[1]!.text).toContain('WHERE r.product_id = $2');
    // 3. The count: one statement, the lease renewed, guarded by the lease, the engine, the step and the cap.
    expect(calls[2]!.text).toContain("UPDATE photo_model_runs SET round_calls = round_calls + 1, lease_until = now() + interval '480 seconds'");
    expect(guardOf(calls[2]!.text)).toContain(`WHERE ${HELD} AND engine = 'DETAILED' AND step IN ('CLASSIFY', 'AGENT', 'AGENT_CHECK') AND round_calls < $::int RETURNING round_calls`);
    expect(calls[2]!.values).toEqual([RUN, 'token-1', 24]);
  });

  it('noteAgentCall: a spent round budget or a product at its cap counts nothing; both compare the spend so far', async () => {
    const spent = fake(ledger({ round: '1200000' }));
    expect(await spent.runs.noteAgentCall(detailed(), budget)).toEqual({ kind: 'ROUND_BUDGET' });
    // The round's budget stops it before the product is even read, and nothing is written.
    expect(spent.calls).toHaveLength(1);
    const capped = fake(ledger({ round: '10', product: '6000000' }));
    expect(await capped.runs.noteAgentCall(detailed(), budget)).toEqual({ kind: 'PRODUCT_CAPPED' });
    expect(capped.calls).toHaveLength(2);
    expect(capped.calls.some((call) => call.text.includes('UPDATE'))).toBe(false);
    // One micro-USD under each: the call is counted, although its worst case (0.82 USD) would cross both.
    expect(await fake(ledger({ round: '1199999', product: '5999999' })).runs.noteAgentCall(detailed(), budget)).toEqual({ kind: 'NOTED', calls: 1 });
  });

  it('noteAgentCall: REFUSED for a FAST run or a count already at the cap (no statement), and for a row the statement does not take', async () => {
    const none = fake(ledger());
    expect(await none.runs.noteAgentCall(claimed(), budget)).toEqual({ kind: 'REFUSED' });
    expect(await none.runs.noteAgentCall(detailed({ roundCalls: 24 }), budget)).toEqual({ kind: 'REFUSED' });
    expect(await none.runs.noteAgentCall(detailed({ roundCalls: 64 }), { ...budget, cap: 64 })).toEqual({ kind: 'REFUSED' });
    expect(none.calls).toEqual([]);
    // The lease was lost, the row is at another step, or another claim already counted up to the cap: the row decides.
    const lost = fake(ledger({ counted: null }));
    expect(await lost.runs.noteAgentCall(detailed({ roundCalls: 3 }), budget)).toEqual({ kind: 'REFUSED' });
    expect(lost.calls).toHaveLength(3);
  });

  // P0 merge review B2: a call the client never sent gives its count back, guarded by the lease and the count it noted.
  it('unnoteAgentCall: one statement, the count it noted (never twice, never another claim\'s); a FAST run or a bad count writes nothing', async () => {
    const { runs, calls } = fake((call) => (call.text.includes('round_calls - 1') ? [{ round_calls: 2 }] : undefined));
    expect(await runs.unnoteAgentCall(detailed({ roundCalls: 3 }), 3)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.text).toContain('UPDATE photo_model_runs SET round_calls = round_calls - 1');
    expect(guardOf(calls[0]!.text)).toContain(`WHERE ${HELD} AND engine = 'DETAILED' AND round_calls = $::int RETURNING round_calls`);
    expect(calls[0]!.values).toEqual([RUN, 'token-1', 3]);
    expect(await runs.unnoteAgentCall(claimed(), 1)).toBe(false);
    expect(await runs.unnoteAgentCall(detailed(), 0)).toBe(false);
    expect(calls).toHaveLength(1);
    // The lease was lost or the count moved: the row does not take it.
    expect(await fake(() => []).runs.unnoteAgentCall(detailed({ roundCalls: 3 }), 3)).toBe(false);
  });

  it('noteAgentCall: a cap outside 1 to 64, a budget that is not above zero, a missing product or a bad date is a caller\'s error', async () => {
    const { runs, calls } = fake(ledger());
    for (const cap of [0, 65, 2.5, Number.NaN]) await expect(runs.noteAgentCall(detailed(), { ...budget, cap })).rejects.toThrow(PhotoModelStoreError);
    await expect(runs.noteAgentCall(detailed(), { ...budget, roundBudgetMicroUsd: 0n })).rejects.toThrow('INPUT_INVALID');
    await expect(runs.noteAgentCall(detailed({ productId: null }), budget)).rejects.toThrow('INPUT_INVALID');
    await expect(runs.noteAgentCall(detailed(), { ...budget, roundStartedAt: new Date(Number.NaN) })).rejects.toThrow('INPUT_INVALID');
    expect(calls).toEqual([]);
  });

  it('roundSpend sums the run\'s ledger rows since the round started; a row without a cost adds nothing', async () => {
    const { runs, calls } = fake(() => [{ spent: '123456' }]);
    expect(await runs.roundSpend({ operationId: `pm-${RUN}` }, SINCE)).toBe(123_456n);
    expect(calls[0]!.text).toBe('SELECT COALESCE(sum(COALESCE(a.cost_micro_usd, $1::bigint)), 0)::bigint::text AS spent FROM ai_calls a WHERE a.operation_id = $2 AND a.created_at >= $3::timestamptz');
    expect(calls[0]!.values).toEqual(['0', `pm-${RUN}`, SINCE]);
    expect(await fake(() => []).runs.roundSpend({ operationId: `pm-${RUN}` }, SINCE)).toBe(0n);
  });

  it('steps are read with the run\'s engine: neither engine advances into the other\'s, and AGENT -> AGENT is an advance', async () => {
    const { runs, calls } = fake();
    expect(await runs.advance(detailed({ step: 'PREPARE' }), 'CLASSIFY', { phase: 'CLASSIFY', seq: 0 })).toBe(true);
    expect(await runs.advance(detailed(), 'AGENT', { phase: 'AGENT', seq: 4 })).toBe(true);
    expect(await runs.advance(detailed(), 'FINISH')).toBe(true);
    expect(guardOf(calls[1]!.text)).toContain(`WHERE ${HELD} AND step = $`);
    expect(calls[1]!.text).toContain('attempts = 0');
    const before = calls.length;
    for (const to of PHOTO_MODEL_STEPS) {
      // A FAST run never reaches a DETAILED step; a DETAILED run never a FAST one. The worker steps have their own methods.
      if (['CLASSIFY', 'AGENT', 'AGENT_BUILD', 'AGENT_CHECK', 'FINISH'].includes(to)) await expect(runs.advance(claimed({ step: 'PREPARE' }), to)).rejects.toThrow('STEP_NOT_ALLOWED');
      if (['DRAFT', 'REVISE', 'BUILD', 'FIX', 'FRAME', 'AGENT_BUILD', 'RENDER', 'READY'].includes(to)) await expect(runs.advance(detailed(), to)).rejects.toThrow('STEP_NOT_ALLOWED');
    }
    await expect(runs.advance(detailed({ step: 'PREPARE', round: { id: 'round-2', origin: 'CORRECTION', layer: 'PARTS', baseVersionId: VERSION } }), 'CLASSIFY')).rejects.toThrow('STEP_NOT_ALLOWED');
    expect(calls).toHaveLength(before);
  });

  it('the sculpt job\'s wait: AGENT -> AGENT_BUILD on a DETAILED run only, try 1, a nonce that is the deadline, and one more enqueue', async () => {
    const { runs, calls } = fake((call) => (call.text.includes('worker_tries = worker_tries + 1') ? [{ worker_tries: 2, wait_ms: 1_797_000_000_456n }] : [{ wait_ms: 1_797_000_000_123n }]));
    const work = { phase: 'AGENT', seq: 5, builds: 2 };
    const wait = await runs.waitForWorker(detailed(), 'AGENT_BUILD', 180, { build: 3, work });
    expect(wait).toBe(waitNonce(1_797_000_000_123n));
    // The job's payload says the wait twice: the nonce and the number the worker matches against the row (spec §5.6b).
    expect(waitMsOf(wait!)).toBe(1_797_000_000_123);
    expect(calls[0]!.text).toContain("SET status = 'WAITING_WORKER', step = $1, worker_tries = 1");
    expect(calls[0]!.values[0]).toBe('AGENT_BUILD');
    // Review of A1: the build's wait is recorded with the wait, in the same UPDATE: `work.lastBuild` = the build, try 1 and
    // the deadline this statement writes (the same expression as `worker_deadline_at`, at the column's milliseconds).
    expect(calls).toHaveLength(1);
    expect(calls[0]!.text).toContain("worker_deadline_at = now() + ($2::int * interval '1 second')");
    expect(calls[0]!.text).toContain("work = $3::jsonb || jsonb_build_object('lastBuild', jsonb_build_object('build', $4::int, 'tries', 1, 'waitMs', (EXTRACT(EPOCH FROM (now() + ($5::int * interval '1 second'))::timestamp(3)) * 1000)::bigint))");
    expect(calls[0]!.values.slice(1, 5)).toEqual([180, JSON.stringify(work), 3, 180]);
    expect(guardOf(calls[0]!.text)).toContain(`WHERE ${HELD} AND step = $ RETURNING (EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint AS wait_ms`);
    expect(await runs.enqueueAgain(detailed({ step: 'AGENT_BUILD' }), 180)).toEqual({ tries: 2, wait: waitNonce(1_797_000_000_456n) });
    expect(calls[1]!.text).toContain("step IN ('SCAN_MEASURE', 'RENDER', 'AGENT_BUILD')");
    // The second try is a new wait: `lastBuild` keeps its build and takes the new try and deadline; other steps keep `work`.
    expect(calls[1]!.text).toContain("work = CASE WHEN step = 'AGENT_BUILD' AND jsonb_typeof(work -> 'lastBuild') = 'object' THEN jsonb_set(work, '{lastBuild}', (work -> 'lastBuild') || jsonb_build_object('tries', worker_tries + 1, 'waitMs', (EXTRACT(EPOCH FROM (now() + ($2::int * interval '1 second'))::timestamp(3)) * 1000)::bigint)) ELSE work END");
    // A scan's wait writes no working state, as before.
    const scan = fake(() => [{ wait_ms: 5n }]);
    await scan.runs.waitForWorker(claimed({ step: 'PREPARE' }), 'SCAN_MEASURE', 60);
    expect(scan.calls[0]!.text).not.toContain('work =');
    const before = calls.length;
    await expect(runs.waitForWorker(claimed({ step: 'BUILD' }), 'AGENT_BUILD', 180, { build: 1, work })).rejects.toThrow('STEP_NOT_ALLOWED');
    await expect(runs.waitForWorker(detailed({ step: 'AGENT_CHECK' }), 'AGENT_BUILD', 180, { build: 1, work })).rejects.toThrow('STEP_NOT_ALLOWED');
    await expect(runs.waitForWorker(detailed({ step: 'PREPARE' }), 'SCAN_MEASURE', 180)).rejects.toThrow('STEP_NOT_ALLOWED');
    // A build's wait without its build, with a build outside 1 to 64, or with a working state that holds a score key.
    await expect(runs.waitForWorker(detailed(), 'AGENT_BUILD' as never, 180)).rejects.toThrow('INPUT_INVALID');
    for (const build of [0, 65, 1.5]) await expect(runs.waitForWorker(detailed(), 'AGENT_BUILD', 180, { build, work })).rejects.toThrow('INPUT_INVALID');
    await expect(runs.waitForWorker(detailed(), 'AGENT_BUILD', 180, { build: 1, work: { score: 1 } })).rejects.toThrow('SCORE_KEY');
    expect(calls).toHaveLength(before);
    expect([waitMsOf(''), waitMsOf('ZZ'), waitMsOf('0'), waitMsOf('00a'), waitMsOf('zzzzzzzzzzzzzzzz')]).toEqual([null, null, null, null, null]);
  });

  it('a DETAILED version is made at FINISH with its forma script; a FAST one never has a script', async () => {
    const answer: Respond = (call) => {
      if (call.text.includes('FOR UPDATE')) return [{ id: RUN }];
      if (call.text.startsWith('INSERT INTO photo_model_versions')) return [{ id: VERSION, n: 1 }];
      return undefined;
    };
    const { runs, calls } = fake(answer);
    const script = 'part top = box(800, 500, 30)\n';
    expect(await runs.recordVersion(detailed({ step: 'FINISH' }), version({ draft: { engine: 'DETAILED', tier: 'MODERATE' }, script }))).toEqual({ id: VERSION, n: 1 });
    const insert = calls.find((call) => call.text.startsWith('INSERT INTO photo_model_versions'))!;
    expect(insert.text).toContain('status, created_at, engine, script)');
    expect(insert.values.slice(6)).toEqual([script, RUN, 'token-1', 'DETAILED']);
    const before = calls.length;
    // Refused before any statement: no script, an empty one, one over 256 KiB (in bytes, not characters), a FAST version with one, a step that is not FINISH.
    await expect(runs.recordVersion(detailed({ step: 'FINISH' }), version())).rejects.toThrow('INPUT_INVALID');
    await expect(runs.recordVersion(detailed({ step: 'FINISH' }), version({ script: '' }))).rejects.toThrow('INPUT_INVALID');
    await expect(runs.recordVersion(detailed({ step: 'FINISH' }), version({ script: 'ş'.repeat(PHOTO_MODEL_SCRIPT_MAX_BYTES / 2 + 1) }))).rejects.toThrow('INPUT_INVALID');
    await expect(runs.recordVersion(claimed(), version({ script }))).rejects.toThrow('INPUT_INVALID');
    await expect(runs.recordVersion(detailed({ step: 'AGENT' }), version({ script }))).rejects.toThrow('STEP_NOT_ALLOWED');
    await expect(runs.recordVersion(detailed({ step: 'FINISH' }), version({ script, draft: { tier: 'SIMPLE', Score: 1 } }))).rejects.toThrow('SCORE_KEY');
    expect(calls).toHaveLength(before);
    expect(await fake(answer).runs.recordVersion(detailed({ step: 'FINISH' }), version({ script: 'ş'.repeat(PHOTO_MODEL_SCRIPT_MAX_BYTES / 2) }))).toEqual({ id: VERSION, n: 1 });
  });

  it('rows are read with their engine: the run\'s and each version\'s; the runner alone reads a version\'s script', async () => {
    const run = { id: RUN, status: 'READY', step: 'READY', rounds_used: 0, purge_due_at: new Date(0), created_at: new Date(0) };
    const row = { id: VERSION, run_id: RUN, n: 1, round_id: 'r', origin: 'FIRST', status: 'READY', frame_count: 3, created_at: new Date(0), files_purged: false };
    const { runs, calls } = fake((call) => (call.text.includes('FROM photo_model_versions v') ? [{ ...row, engine: 'DETAILED', script: 'part a = box(1, 1, 1)' }] : [{ ...run, engine: 'DETAILED', material_hint: 'ayak #CDB696' }]));
    const live = (await runs.liveRunForVendor('v1', 'p1'))!;
    expect(live.engine).toBe('DETAILED');
    // OC-21 B: the run's material hint is read with it.
    expect(live.materialHint).toBe('ayak #CDB696');
    expect(calls[0]!.text).toContain('r.status, r.step, r.engine, r.material_hint, r.failure_code');
    const [listed] = await runs.versionsForVendor('v1', RUN);
    expect(listed!.engine).toBe('DETAILED');
    expect(listed).not.toHaveProperty('script');
    expect(calls[1]!.text).toContain("(v.frame ->> 'ranAs') AS frame_ran_as, v.engine, (v.build_report -> 'revision' ->> 'unnamedDrift') AS unnamed_drift FROM");
    expect(calls[1]!.text).not.toContain('v.script');
    expect(await runs.versionForRunner(RUN, VERSION)).toMatchObject({ engine: 'DETAILED', script: 'part a = box(1, 1, 1)' });
    // A row read without the column (or a fake's) is FAST with no script.
    const old = fake((call) => (call.text.includes('FROM photo_model_versions v') ? [row] : [run]));
    expect((await old.runs.liveRunForVendor('v1', 'p1'))!).toMatchObject({ engine: 'FAST', materialHint: null });
    expect(await old.runs.versionForRunner(RUN, VERSION)).toMatchObject({ engine: 'FAST', script: null });
  });
});
