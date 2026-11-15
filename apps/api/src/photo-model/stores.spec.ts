import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { PhotoModelRoundStore } from './round-store';
import { PHOTO_MODEL_LIVE_STATUSES } from './run-state';
import { PhotoModelRunStore, PhotoModelStoreError, type ClaimedRun, type NewVersion, type PhotoModelDb } from './run-store';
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
  const runs = new PhotoModelRunStore(prisma);
  return { runs, rounds: new PhotoModelRoundStore(prisma, runs), calls, tx: client as unknown as PhotoModelDb };
}

const RUN = '0198a7c2-1111-7222-8333-444455556666';
const VERSION = '0198a7c2-2222-7222-8333-444455556666';
const QUESTION = '0198a7c2-3333-7222-8333-444455556666';
const SHA = 'cd'.repeat(32);
const caps = { maxRounds: 6, productBudgetMicroUsd: 6_000_000n };
const claimed = (over: Partial<ClaimedRun> = {}): ClaimedRun => ({
  id: RUN, productId: 'p1', vendorId: 'v1', evidenceId: 'e1', scanAssetId: null, step: 'BUILD', attempts: 1, leaseToken: 'token-1',
  round: { id: 'round-1', origin: 'FIRST', layer: null, baseVersionId: null }, roundTasks: ['draft'], work: null, scanMeasure: null,
  worker: { tries: 0, done: false, failureCode: null, deadlinePassed: false }, promptVersion: 'pm-v1', operationId: `pm-${RUN}`,
  purgeDueAt: new Date(0), createdAt: new Date(0), ...over,
});
const version = (over: Partial<NewVersion> = {}): NewVersion => ({
  draft: { boxes: [] }, frame: null, buildReport: { issues: [] }, checks: [{ code: 'DETAIL_UNCHECKED', status: 'UNCHECKED' }],
  frameShas: [SHA, SHA, SHA], renderDeadlineSeconds: 360, ...over,
});
const HELD = "id = $ AND lease_token = $ AND status = 'RUNNING' AND lease_until > now()";
const guardOf = (text: string) => text.replace(/\$\d+/g, '$');
const enrolInput = { productId: 'p1', vendorId: 'v1', evidenceId: 'e1', startedById: 'u1', scanAssetId: null, promptVersion: 'pm-v1', caps };

describe('PhotoModelRunStore.enrol', () => {
  const answers = (over: { vendor?: number; product?: number; spent?: string; inserted?: boolean; live?: boolean }): Respond => (call) => {
    if (call.text.includes('AS vendor')) return [{ vendor: over.vendor ?? 0, product: over.product ?? 0 }];
    if (call.text.includes('AS spent')) return [{ rounds: 0, spent: over.spent ?? '0' }];
    if (call.text.startsWith('INSERT INTO photo_model_runs')) return over.inserted === false ? [] : [{ id: call.values[0] }];
    if (call.text.startsWith('SELECT id FROM photo_model_runs WHERE product_id')) return over.live ? [{ id: 'other' }] : [];
    return undefined;
  };

  it.each([[{ vendor: 10, product: 0 }], [{ vendor: 4, product: 3 }]])('a day cap %j inserts nothing', async (counts) => {
    const { runs, calls } = fake(answers(counts));
    expect(await runs.enrol(enrolInput)).toEqual({ kind: 'DAY_CAPPED' });
    expect(calls[0]!.text).toContain("pg_advisory_xact_lock(hashtextextended('photo-model:enrol', 0))");
    expect(calls.some((call) => call.text.startsWith('INSERT'))).toBe(false);
  });

  it('the product\'s spend cap, read from the ledger over all of its runs, inserts nothing', async () => {
    const { runs, calls } = fake(answers({ spent: '5340001' }));
    expect(await runs.enrol(enrolInput)).toEqual({ kind: 'PRODUCT_CAPPED' });
    const usage = calls.find((call) => call.text.includes('AS spent'))!;
    expect(usage.text).toContain('FROM ai_calls a WHERE a.operation_id = r.operation_id');
    expect(usage.text).toContain('WHERE r.product_id = $1');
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
    expect(await lost.runs.noteCall(run, 'fix')).toBeNull();
    expect(await lost.runs.waitForWorker(scanRun, 'SCAN_MEASURE', 300)).toBe(false);
    expect(await lost.runs.enqueueAgain(waiting, 300)).toBeNull();
    expect(await lost.runs.release(run, { afterMs: 60_000, countAttempt: false, code: 'AI_BUSY' })).toBe(false);
    expect(await lost.runs.waitForBudget(run, 'VENDOR_BUDGET')).toBe(false);
    expect(await lost.runs.waitForVendor(waiting, { declared: {}, scan: {} })).toBe(false);
    expect(await lost.runs.failRound(run, 'DRAFT_UNUSABLE')).toBe(false);
    expect(await lost.runs.recordVersion(run, version())).toBeNull();
    expect(await lost.runs.finishRound(claimed({ step: 'RENDER' }))).toBeNull();
    expect(lost.calls).toHaveLength(12);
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
    expect(calls[0]!.text).not.toContain('work =');
    expect(calls[1]!.values).toContain('{"draft":{"boxes":[]}}');
    expect(calls[2]!.text).toContain('work = $2::jsonb');
    expect(calls[2]!.values[1]).toBeNull();
  });

  it('a call is noted before it is sent; the list never passes ten entries', async () => {
    const { runs, calls } = fake();
    expect(await runs.noteCall(claimed(), 'repair')).toEqual(['draft', 'repair']);
    expect(calls[0]!.text).toContain('round_tasks = round_tasks || to_jsonb($1::text)');
    expect(calls[0]!.text).toContain('jsonb_array_length(round_tasks) < 10');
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
    expect(await waiting.runs.answerSizeQuestion({ runId: RUN, answer: { choice: 'USE_SCAN' }, answeredById: 'u1' })).toBe(true);
    expect(waiting.calls[1]!.text).toContain("WHERE run_id = $3 AND code = 'SIZE_MISMATCH' AND status = 'OPEN'");
    expect(waiting.calls[2]!.text).toContain("SET status = 'PENDING', step = 'DRAFT'");
    const notWaiting = fake();
    expect(await notWaiting.runs.answerSizeQuestion({ runId: RUN, answer: { choice: 'USE_SCAN' }, answeredById: 'u1' })).toBe(false);
    expect(notWaiting.calls).toHaveLength(1);
  });
});

describe('PhotoModelRunStore: the worker', () => {
  it('waiting starts at try 1 with a deadline and no lease; a second enqueue needs a try left', async () => {
    const { runs, calls } = fake((call) => (call.text.includes('RETURNING worker_tries') ? [{ worker_tries: 2 }] : undefined));
    expect(await runs.waitForWorker(claimed({ step: 'PREPARE', roundTasks: [] }), 'SCAN_MEASURE', 300)).toBe(true);
    expect(calls[0]!.text).toContain("SET status = 'WAITING_WORKER', step = $1, worker_tries = 1, worker_result_at = NULL, worker_failure_code = NULL");
    expect(calls[0]!.text).toContain('lease_until = NULL, lease_token = NULL');
    expect(await runs.enqueueAgain(claimed({ step: 'RENDER' }), 360)).toBe(2);
    expect(calls[1]!.text).toContain('worker_tries = worker_tries + 1');
    expect(calls[1]!.text).toContain('worker_tries BETWEEN 1 AND $4::int');
    expect(calls[1]!.values[3]).toBe(1);
    await expect(runs.enqueueAgain(claimed(), 0)).rejects.toMatchObject({ code: 'INPUT_INVALID' });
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
    const { runs, calls } = fake((call) => (call.text.startsWith('INSERT INTO photo_model_versions') ? [{ id: call.values[0], n: 3 }] : undefined));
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
    expect(insert).toContain("r.lease_token = $8 AND r.status = 'RUNNING' AND r.lease_until > now()");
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

  it('versions are read newest first by n, and never with their draft, frame or build report', async () => {
    const { runs, calls } = fake();
    await runs.versionsOfRun(RUN);
    await runs.versionsOfProduct('p1', 20);
    await runs.acceptedVersions(20, new Date(5));
    await runs.acceptedVersions(20);
    expect(calls[0]!.text).toMatch(/ORDER BY v\.n DESC$/);
    expect(calls[1]!.text).toContain('ORDER BY r.created_at DESC, r.id DESC, v.n DESC');
    for (const call of calls) expect(call.text).not.toMatch(/v\.draft|v\.frame\b|v\.build_report/);
    // Only the runner reads a whole version, and only of its own run.
    await runs.versionForRunner(RUN, VERSION);
    expect(calls.at(-1)!.text).toContain('v.draft, v.frame, v.build_report, v.frame_shas, v.validation FROM photo_model_versions v WHERE v.id = $1 AND v.run_id = $2');
  });
});

describe('PhotoModelRunStore: ends and the purge', () => {
  it('a failed round goes READY when a rendered version stands, else FAILED and due for the purge; a RENDERING version is ended', async () => {
    const { runs, calls } = fake();
    expect(await runs.failRound(claimed(), 'WORKER_TIMEOUT')).toBe(true);
    const text = calls[0]!.text;
    expect(text).toContain("CASE WHEN EXISTS (SELECT 1 FROM photo_model_versions v WHERE v.run_id = r.id AND v.status = 'READY') THEN 'READY' ELSE 'FAILED' END AS status");
    expect(text).toContain("SET status = 'FAILED', failure_code = $3, rendered_at = now() FROM target WHERE v.run_id = target.id AND v.status = 'RENDERING'");
    expect(text).toContain("finished_at = CASE WHEN target.status = 'FAILED' THEN now() END");
    expect(text).toContain("purge_due_at = CASE WHEN target.status = 'FAILED' THEN LEAST(r.purge_due_at, date_trunc('milliseconds', now())) ELSE r.purge_due_at END");
    expect(calls[0]!.values).toEqual([RUN, 'token-1', 'WORKER_TIMEOUT', 'WORKER_TIMEOUT']);
  });

  it('a run that used its three claims of a step and is not held is INTERRUPTED', async () => {
    const { runs, calls } = fake(() => 2);
    expect(await runs.failInterrupted()).toBe(2);
    expect(calls[0]!.text).toContain("r.attempts >= 3 AND ((r.status = 'RUNNING' AND r.lease_until < now()) OR r.status = 'PENDING')");
    expect(calls[0]!.values).toEqual(['INTERRUPTED', 'INTERRUPTED']);
  });

  it('cancel ends live runs by id or by photo set, makes their files due now and closes what was open', async () => {
    const { runs, calls, tx } = fake((call) => (call.kind === 'query' ? [{ id: RUN }] : undefined));
    expect(await runs.cancel({ runId: RUN }, 'CANCELLED_BY_VENDOR')).toEqual([RUN]);
    expect(await runs.cancel({ evidenceId: 'e1' }, 'SET_REPLACED', tx)).toEqual([RUN]);
    expect(calls[0]!.text).toContain("SET status = 'CANCELLED', failure_code = $1, finished_at = now(), purge_due_at = LEAST(r.purge_due_at, date_trunc('milliseconds', now()))");
    expect(calls[0]!.text).toContain(`WHERE r.id = $2 AND r.status IN (${PHOTO_MODEL_LIVE_STATUSES.map((status) => `'${status}'`).join(', ')})`);
    expect(calls[1]!.text).toContain('WHERE r.evidence_id = $2 AND r.status IN');
    expect(calls[0]!.text).toContain("UPDATE photo_model_questions q SET status = 'CLOSED'");
    expect(calls[0]!.text).toContain("SET status = 'FAILED', failure_code = 'RUN_ENDED'");
  });

  it('the purge claims due runs with SKIP LOCKED, ends live ones as EXPIRED with the reason, and leaves a run under a live runner lease', async () => {
    const { runs, calls } = fake(() => [{ id: RUN }]);
    expect(await runs.claimPurge(50)).toEqual([{ id: RUN }]);
    const text = calls[0]!.text;
    expect(text).toContain('FOR UPDATE OF r SKIP LOCKED');
    expect(text).toContain('r.purged_at IS NULL AND (r.purge_lease_until IS NULL OR r.purge_lease_until < now()) AND (r.lease_until IS NULL OR r.lease_until < now())');
    expect(text).toContain('r.purge_due_at <= now() OR r.product_id IS NULL OR r.vendor_id IS NULL OR r.evidence_id IS NULL OR p.deleted_at IS NOT NULL OR e.purged_at IS NOT NULL OR e.expires_at <= now()');
    expect(text).toContain("THEN 'EXPIRED' ELSE r.status END");
    expect(text).toContain("'PRODUCT_GONE'");
    expect(text).toContain("'EVIDENCE_GONE'");
    expect(text).toContain("purge_lease_until = now() + interval '300 seconds', purge_attempt_at = clock_timestamp()");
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
    await runs.runSpend(RUN);
    expect(calls[1]!.values).toEqual([`pm-${RUN}`]);
    await runs.resetProductCaps('p1');
    expect(calls[2]!.text).toContain('SET rounds_forgiven = r.rounds_used');
    expect(await fake().runs.productUsage('p1')).toEqual({ roundsUsed: 0, spentMicroUsd: 0n });
  });

  it('the remaining reads', async () => {
    const { runs, calls } = fake();
    expect(await runs.liveRunOfProduct('p1')).toBeNull();
    await runs.liveRunOfProduct('p1', undefined, true);
    await runs.liveRunOfEvidence('e1', undefined, true);
    expect(await runs.hasAssetInReview(RUN)).toBe(false);
    expect(await runs.latestRunForVendor('v1', 'p1')).toBeNull();
    expect(await runs.runOfAcceptedAsset('a1')).toBeNull();
    expect(await runs.purgeOverdueCount()).toBe(0);
    expect(calls[1]!.text).toMatch(/FOR UPDATE$/);
    expect(calls[3]!.text).toContain("a.status = 'ADMIN_REVIEW'");
    expect(calls[4]!.text).toContain('WHERE r.vendor_id = $1 AND r.product_id = $2');
    expect(calls[5]!.text).toContain('WHERE v.asset_id = $1');
    for (const call of calls) expect(call.text).not.toMatch(/\bwork\b|draft|build_report/);
  });
});

describe('PhotoModelRoundStore.queueRound', () => {
  const point = { text: 'Ayaklar daha ince', photo: null, render: { versionId: VERSION, view: 'front' as const, rect: { x: 0, y: 0, w: 0.5, h: 0.5 } }, counts: { LEGS: 3 } };
  const correction = { origin: 'CORRECTION' as const, layer: 'PARTS' as const, baseVersionId: VERSION, points: [point, { ...point, render: null, counts: null }] };
  const answers = (over: { status?: string | null; rounds?: number; spent?: string; ready?: number; open?: unknown[]; queued?: number } = {}): Respond => (call) => {
    if (call.text.startsWith('SELECT product_id, status')) return over.status === null ? [] : [{ product_id: 'p1', status: over.status ?? 'READY' }];
    if (call.text.includes('AS spent')) return [{ rounds: over.rounds ?? 0, spent: over.spent ?? '0' }];
    if (call.text.startsWith('SELECT id FROM photo_model_versions')) return Array.from({ length: over.ready ?? 1 }, () => ({ id: VERSION }));
    if (call.text.startsWith('SELECT id, kind, options')) return over.open ?? [];
    if (call.text.startsWith('UPDATE photo_model_runs')) return over.queued ?? 1;
    return undefined;
  };
  const input = { runId: RUN, createdById: 'u1', caps, round: correction };
  const wrote = (calls: Call[]) => calls.some((call) => call.kind === 'execute');

  it.each(['PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'FAILED', 'CANCELLED', 'EXPIRED', null])('a run that is %s is not idle: nothing is written', async (status) => {
    const { rounds, calls } = fake(answers({ status }));
    expect(await rounds.queueRound(input)).toEqual({ kind: 'NOT_IDLE', status });
    expect(calls[0]!.text).toMatch(/FOR UPDATE$/);
    expect(wrote(calls)).toBe(false);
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
    expect(marks.calls[2]!.text).toContain("WHERE run_id = $1 AND status = 'READY' AND id IN ($2)");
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

  it('the reads: corrections by round and position, questions by version and position', async () => {
    const { rounds, calls } = fake((call) => (call.text.startsWith('SELECT run_id FROM photo_model_corrections') ? [{ run_id: RUN }] : undefined));
    expect(await rounds.correctionsOfRun(RUN)).toEqual([]);
    expect(await rounds.correctionsOfRound('round-1')).toEqual([]);
    expect(await rounds.questionsOfRun(RUN)).toEqual([]);
    expect(await rounds.questionsOfRun(RUN, 'OPEN')).toEqual([]);
    expect(await rounds.answersOfRound(RUN, 'round-1')).toEqual([]);
    expect(calls[0]!.text).toContain('ORDER BY created_at, round_id, position');
    expect(calls[3]!.text).toContain('ORDER BY created_at, version_id NULLS FIRST, position');
    expect(calls[4]!.text).toContain('AND status = $2');
  });
});
