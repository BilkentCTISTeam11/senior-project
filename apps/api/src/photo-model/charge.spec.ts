import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MemoryCharge } from './__fixtures__/memory-charge';
import {
  NoCharge, ScanCreditsCharge, PHOTO_MODEL_CHARGE, PHOTO_MODEL_CREDIT_COST, PHOTO_MODEL_DETAILED_TIER_CREDITS, photoModelChargeKey, photoModelRoundCost, PhotoModelCreditsExhausted, photoModelTierDifference, type PhotoModelCharge,
} from './charge';
import { PhotoModelModule } from './photo-model.module';
import { PhotoModelRoundStore, type RoundRequest } from './round-store';
import { PhotoModelRunStore, type ClaimedRun, type PhotoModelDb } from './run-store';

/**
 * OC-17 part B4 (spec §4): the credits port, its costs, and its call sites in the stores, against a recording fake client
 * (as stores.spec.ts). That a refusal rolls back what the transaction wrote is shown on PostgreSQL in
 * test/photo-model-runs.db-check.ts ("OC-17 B4").
 */
type Call = { kind: 'query' | 'execute'; text: string; values: unknown[] };
type Respond = (call: Call) => unknown;

function fake(charge: PhotoModelCharge, respond: Respond = () => undefined) {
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
  const runs = new PhotoModelRunStore(prisma, charge);
  return { runs, rounds: new PhotoModelRoundStore(prisma, runs), calls, tx: client as unknown as PhotoModelDb };
}

const RUN = '0198a7c2-1111-7222-8333-444455556666';
const VERSION = '0198a7c2-2222-7222-8333-444455556666';
const caps = { maxRounds: 6, productBudgetMicroUsd: 6_000_000n };
const enrolInput = { productId: 'p1', vendorId: 'v1', evidenceId: 'e1', startedById: 'u1', scanAssetId: null, promptVersion: 'pm-v1', caps };

describe('OC-17 B4: what a round costs', () => {
  it('the owner\'s launch costs are named constants: FAST 10, DETAILED 20, a revision 5, the first revision 0', () => {
    expect(PHOTO_MODEL_CREDIT_COST).toEqual({ FAST: 10, DETAILED: 20, REVISION: 5, FIRST_REVISION: 0 });
  });

  it('a first round costs 10 on FAST and 20 on DETAILED, as its own kind', () => {
    expect(photoModelRoundCost({ origin: 'FIRST', engine: 'FAST' })).toEqual({ kind: 'photo_model_fast', credits: 10 });
    expect(photoModelRoundCost({ origin: 'FIRST', engine: 'DETAILED' })).toEqual({ kind: 'photo_model_detailed', credits: 20 });
  });

  it.each(['FAST', 'DETAILED'] as const)('on %s the first revision is free and every later one costs 5', (engine) => {
    expect(photoModelRoundCost({ origin: 'CORRECTION', engine, priorRevisions: 0 })).toBeNull();
    expect(photoModelRoundCost({ origin: 'CORRECTION', engine })).toBeNull();
    for (const prior of [1, 2, 5]) expect(photoModelRoundCost({ origin: 'CORRECTION', engine, priorRevisions: prior })).toEqual({ kind: 'photo_model_revision', credits: 5 });
  });

  it('owner 2026-12-14: an ANSWER round is a revision (first free, later 5); a PHOTOS_ADDED round costs nothing, however many revisions came before', () => {
    expect(photoModelRoundCost({ origin: 'ANSWER', engine: 'FAST', priorRevisions: 0 })).toBeNull();
    expect(photoModelRoundCost({ origin: 'ANSWER', engine: 'FAST', priorRevisions: 1 })).toEqual({ kind: 'photo_model_revision', credits: 5 });
    expect(photoModelRoundCost({ origin: 'PHOTOS_ADDED', engine: 'FAST', priorRevisions: 3 })).toBeNull();
  });

  it('the idempotency key is pm-<runId>-<roundId>, within main\'s 200 characters', () => {
    expect(photoModelChargeKey(RUN, VERSION)).toBe(`pm-${RUN}-${VERSION}`);
    expect(photoModelChargeKey(RUN, VERSION).length).toBeLessThanOrEqual(200);
  });
});

describe('OC-29 decision 3: a DETAILED first round priced by its product class (the shape; the amounts are the owner\'s)', () => {
  it('one price per class, each today\'s DETAILED 20 until the owner sets them, so no round is charged differently yet', () => {
    expect(Object.keys(PHOTO_MODEL_DETAILED_TIER_CREDITS).sort()).toEqual(['COMPLEX', 'MODERATE', 'SIMPLE']);
    expect(Object.values(PHOTO_MODEL_DETAILED_TIER_CREDITS).every((credits) => credits === PHOTO_MODEL_CREDIT_COST.DETAILED)).toBe(true);
    for (const tier of ['SIMPLE', 'MODERATE', 'COMPLEX'] as const) expect(photoModelTierDifference(tier)).toBeNull();
  });

  it('the difference against what the start charged: more owed, some owed back, or none', () => {
    expect(photoModelTierDifference('COMPLEX', 10)).toEqual({ more: 10 });
    expect(photoModelTierDifference('SIMPLE', 30)).toEqual({ back: 10 });
    expect(photoModelTierDifference('MODERATE', 20)).toBeNull();
  });
});

describe('OC-17 B4: the adapters', () => {
  it('NoCharge allows every charge and only logs it; a refund only logs', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const none = new NoCharge();
    expect(await none.charge('v1', { kind: 'photo_model_detailed', operationKey: 'pm-a-b', credits: 20 })).toBe('OK');
    await none.refund('v1', 'pm-a-b');
    expect(log.mock.calls.map((call) => String(call[0]))).toEqual([
      'Photo model: would charge vendor v1 20 credits (photo_model_detailed, pm-a-b); no charge.',
      'Photo model: would refund vendor v1 the charge pm-a-b, if any; no charge.',
    ]);
    log.mockRestore();
  });

  it('the module binds the port to the vendor\'s scan credits and exports it', () => {
    const providers = Reflect.getMetadata('providers', PhotoModelModule) as unknown[];
    expect(providers).toContainEqual({ provide: PHOTO_MODEL_CHARGE, useClass: ScanCreditsCharge });
    expect(Reflect.getMetadata('exports', PhotoModelModule) as unknown[]).toContain(PHOTO_MODEL_CHARGE);
  });

  it('Nest injects the bound port into the stores; without a binding the module fails to compile (fail closed at boot)', async () => {
    const memory = new MemoryCharge();
    const bound = await Test.createTestingModule({
      providers: [PhotoModelRunStore, PhotoModelRoundStore, { provide: PrismaService, useValue: {} }, { provide: PHOTO_MODEL_CHARGE, useValue: memory }],
    }).compile();
    expect(bound.get(PhotoModelRunStore).charge).toBe(memory);
    await expect(Test.createTestingModule({ providers: [PhotoModelRunStore, { provide: PrismaService, useValue: {} }] }).compile()).rejects.toThrow(/PhotoModelRunStore/);
  });

  it('the test stand-in keeps main\'s contract: one charge per key, EXHAUSTED changes nothing, a refund once', async () => {
    const memory = new MemoryCharge({ v1: 25 });
    const request = { kind: 'photo_model_fast' as const, operationKey: 'pm-r-1', credits: 10 };
    const db = {} as PhotoModelDb;
    expect(await memory.charge('v1', request, db)).toBe('OK');
    expect(await memory.charge('v1', request, db)).toBe('OK');
    expect(memory.balance.get('v1')).toBe(15);
    expect(await memory.charge('v1', { ...request, operationKey: 'pm-r-2', credits: 20 }, db)).toBe('EXHAUSTED');
    expect(memory.balance.get('v1')).toBe(15);
    await memory.refund('v1', 'pm-r-1', db);
    await memory.refund('v1', 'pm-r-1', db);
    await memory.refund('v1', 'pm-unknown', db);
    expect(memory.balance.get('v1')).toBe(25);
    await expect(memory.charge('v1', request, db)).rejects.toThrow('SCAN_OPERATION_REFUNDED');
  });
});

describe('OC-17 B4: the start is charged after its insert', () => {
  const answers = (over: { inserted?: boolean } = {}): Respond => (call) => {
    if (call.text.startsWith('SELECT id FROM products')) return [{ id: 'p1' }];
    if (call.text.includes('AS vendor')) return [{ vendor: 0, product: 0 }];
    if (call.text.includes('AS spent')) return [{ rounds: 0, spent: '0' }];
    if (call.text.startsWith('INSERT INTO photo_model_runs')) return over.inserted === false ? [] : [{ id: call.values[0] }];
    return undefined;
  };
  const insertOf = (calls: Call[]) => calls.find((call) => call.text.startsWith('INSERT INTO photo_model_runs'))!;

  it.each([['FAST', 'photo_model_fast', 10], ['DETAILED', 'photo_model_detailed', 20]] as const)('a %s start is charged %s %i under the key of the run and its first round', async (engine, kind, credits) => {
    const memory = new MemoryCharge({ v1: 100 });
    const { runs, calls } = fake(memory, answers());
    const outcome = await runs.enrol({ ...enrolInput, engine });
    expect(outcome.kind).toBe('INSERTED');
    const values = insertOf(calls).values;
    // The run's id and its first round's id are the values the INSERT wrote (the 1st value and the one after the operation id).
    const runId = values[0] as string;
    const roundId = values[values.indexOf(`pm-${runId}`) + 1] as string;
    expect(memory.calls).toEqual([{ op: 'charge', vendorId: 'v1', key: `pm-${runId}-${roundId}`, kind, credits, answer: 'OK' }]);
    expect(memory.balance.get('v1')).toBe(100 - credits);
  });

  it('a start that is refused before or at the insert is not charged', async () => {
    const memory = new MemoryCharge({ v1: 100 });
    const { runs } = fake(memory, answers({ inserted: false }));
    expect((await runs.enrol(enrolInput)).kind).toBe('NO_SET');
    expect(memory.calls).toEqual([]);
  });

  it('insufficient credits: in its own transaction the outcome is CREDITS_EXHAUSTED; in the caller\'s, PhotoModelCreditsExhausted is thrown to roll it back', async () => {
    const memory = new MemoryCharge({ v1: 15 });
    const own = fake(memory, answers());
    expect(await own.runs.enrol({ ...enrolInput, engine: 'DETAILED' })).toEqual({ kind: 'CREDITS_EXHAUSTED', credits: 20 });
    const caller = fake(memory, answers());
    await expect(caller.runs.enrol({ ...enrolInput, engine: 'DETAILED' }, caller.tx)).rejects.toBeInstanceOf(PhotoModelCreditsExhausted);
    expect(memory.balance.get('v1')).toBe(15);
    expect(memory.charged()).toEqual([]);
  });
});

/** Statements that change rows; the vendor-day lock (OC-36) changes none. */
const isWrite = (call: { kind: string; text: string }) => call.kind === 'execute' && !call.text.includes('pg_advisory_xact_lock');

describe('OC-17 B4: a round is charged by its kind and the run\'s revisions', () => {
  const point = { text: 'Ayaklar daha ince', photo: null, render: null, counts: null };
  const correction: RoundRequest = { origin: 'CORRECTION', layer: 'PARTS', baseVersionId: VERSION, points: [point] };
  const answers = (over: { engine?: string; priorRevisions?: number } = {}): Respond => (call) => {
    if (call.text.startsWith('SELECT r.product_id, r.status')) return [{ product_id: 'p1', status: 'READY', due: false, engine: over.engine ?? 'FAST' }];
    if (call.text.includes('AS spent')) return [{ rounds: 0, spent: '0' }];
    if (call.text.startsWith('SELECT count(*)::int AS n FROM photo_model_versions')) return [{ n: over.priorRevisions ?? 0 }];
    if (call.text.startsWith('SELECT id FROM photo_model_versions')) return [{ id: VERSION }];
    if (call.text.startsWith('SELECT id, kind, options')) return [{ id: 'q1', kind: 'YES_NO', options: [] }];
    return undefined;
  };
  const input = (round: RoundRequest) => ({ vendorId: 'v1', runId: RUN, createdById: 'u1', caps, round });

  it.each(['FAST', 'DETAILED'])('on a %s run: the first revision is not charged, a later one 5 under pm-<runId>-<roundId>', async (engine) => {
    const memory = new MemoryCharge({ v1: 100 });
    const first = fake(memory, answers({ engine, priorRevisions: 0 }));
    expect((await first.rounds.queueRound(input(correction))).kind).toBe('QUEUED');
    // The revision count is the run's READY versions made by a CORRECTION round: a refunded round made none.
    expect(first.calls.find((call) => call.text.startsWith('SELECT count(*)::int AS n FROM photo_model_versions'))).toMatchObject({
      text: "SELECT count(*)::int AS n FROM photo_model_versions WHERE run_id = $1 AND origin IN ('CORRECTION', 'ANSWER') AND status = 'READY'", values: [RUN],
    });
    expect(memory.calls).toEqual([]);

    const later = fake(memory, answers({ engine, priorRevisions: 1 }));
    const queued = await later.rounds.queueRound(input(correction));
    expect(queued.kind).toBe('QUEUED');
    const roundId = queued.kind === 'QUEUED' ? queued.roundId : '';
    expect(memory.calls).toEqual([{ op: 'charge', vendorId: 'v1', key: `pm-${RUN}-${roundId}`, kind: 'photo_model_revision', credits: 5, answer: 'OK' }]);
    // The charge comes before the first write of the round.
    const charged = later.calls.findIndex((call) => call.text.startsWith('SELECT count(*)'));
    expect(later.calls.findIndex(isWrite)).toBeGreaterThan(charged);
  });

  it('owner 2026-12-14: an ANSWER round is charged as a revision on the shared counter; a PHOTOS_ADDED round never is, so the seam\'s own transaction is never refused', async () => {
    const answer = input({ origin: 'ANSWER', baseVersionId: VERSION, answers: [{ questionId: 'q1', answer: { yes: true } }] });
    const free = new MemoryCharge({});
    // No earlier CORRECTION or ANSWER version: the ANSWER round is the run's first revision, free.
    expect((await fake(free, answers({ priorRevisions: 0 })).rounds.queueRound(answer)).kind).toBe('QUEUED');
    expect(free.calls).toEqual([]);
    const memory = new MemoryCharge({ v1: 7 });
    const { rounds, calls } = fake(memory, answers({ priorRevisions: 1 }));
    const queued = await rounds.queueRound(answer);
    expect(memory.calls).toEqual([{ op: 'charge', vendorId: 'v1', key: `pm-${RUN}-${queued.kind === 'QUEUED' ? queued.roundId : ''}`, kind: 'photo_model_revision', credits: 5, answer: 'OK' }]);
    expect(calls.find((call) => call.text.startsWith('SELECT count(*)::int AS n FROM photo_model_versions'))!.text).toContain("origin IN ('CORRECTION', 'ANSWER')");
    expect(await rounds.queueRound(answer)).toEqual({ kind: 'CREDITS_EXHAUSTED', credits: 5 });
    const none = new MemoryCharge({});
    expect((await fake(none, answers({ priorRevisions: 3 })).rounds.queueRound(input({ origin: 'PHOTOS_ADDED', baseVersionId: VERSION }))).kind).toBe('QUEUED');
    expect(none.calls).toEqual([]);
  });

  it('insufficient credits for a paid revision: CREDITS_EXHAUSTED and nothing is written', async () => {
    const memory = new MemoryCharge({ v1: 4 });
    const { rounds, calls } = fake(memory, answers({ priorRevisions: 2 }));
    expect(await rounds.queueRound(input(correction))).toEqual({ kind: 'CREDITS_EXHAUSTED', credits: 5 });
    expect(calls.some(isWrite)).toBe(false);
    expect(memory.balance.get('v1')).toBe(4);
  });
});

describe('OC-17 part A5: a DETAILED revision under B4\'s charge and the revision reserve', () => {
  const point = { text: 'Tabla daha kalın olmalı.', photo: null, render: null, counts: null };
  const correction: RoundRequest = { origin: 'CORRECTION', layer: 'PARTS', baseVersionId: VERSION, points: [point] };
  const answers = (over: { spent: bigint; priorRevisions: number }): Respond => (call) => {
    if (call.text.startsWith('SELECT r.product_id, r.status')) return [{ product_id: 'p1', status: 'READY', due: false, engine: 'DETAILED' }];
    if (call.text.includes('AS spent')) return [{ rounds: 0, spent: over.spent.toString() }];
    if (call.text.startsWith('SELECT count(*)::int AS n FROM photo_model_versions')) return [{ n: over.priorRevisions }];
    if (call.text.startsWith('SELECT id FROM photo_model_versions')) return [{ id: VERSION }];
    return undefined;
  };
  const input = { vendorId: 'v1', runId: RUN, createdById: 'u1', caps, round: correction };

  it('the first revision is free, the next 5; after a costly first round (2.90 USD) a revision still starts up to 4.40 USD spent, and over it is CAPPED before any charge', async () => {
    const memory = new MemoryCharge({ v1: 100 });
    expect((await fake(memory, answers({ spent: 2_900_000n, priorRevisions: 0 })).rounds.queueRound(input)).kind).toBe('QUEUED');
    expect(memory.calls).toEqual([]);
    const second = await fake(memory, answers({ spent: 4_400_000n, priorRevisions: 1 })).rounds.queueRound(input);
    expect(second.kind).toBe('QUEUED');
    expect(memory.calls).toEqual([{ op: 'charge', vendorId: 'v1', key: `pm-${RUN}-${second.kind === 'QUEUED' ? second.roundId : ''}`, kind: 'photo_model_revision', credits: 5, answer: 'OK' }]);
    const capped = fake(memory, answers({ spent: 4_400_001n, priorRevisions: 1 }));
    expect(await capped.rounds.queueRound(input)).toEqual({ kind: 'CAPPED', reason: 'SPEND' });
    expect(memory.calls).toHaveLength(1);
    expect(capped.calls.some((call) => call.kind === 'execute')).toBe(false);
  });
});

describe('OC-17 B4: a round that ends without a version is refunded, once', () => {
  const claimed = (): ClaimedRun => ({
    id: RUN, productId: 'p1', vendorId: 'v1', evidenceId: 'e1', scanAssetId: null, step: 'BUILD', engine: 'FAST', roundCalls: 0, attempts: 1, leaseToken: 'token-1',
    round: { id: 'round-1', origin: 'FIRST', layer: null, baseVersionId: null }, roundTasks: ['draft'], work: null, scanMeasure: null,
    worker: { tries: 0, done: false, failureCode: null, deadlinePassed: false }, promptVersion: 'pm-v1', operationId: `pm-${RUN}`,
    purgeDueAt: new Date(0), createdAt: new Date(0), claimedAt: new Date(0),
  });
  const ended = (refund: boolean | null, over: { vendor_id?: string | null; round_id?: string | null } = {}) => [{ id: RUN, vendor_id: 'v1', round_id: 'round-1', refund, ...over }];

  it('a failed round is refunded under its key; a round finished instead (its version READY) is not; a lost lease refunds nothing', async () => {
    const memory = new MemoryCharge();
    expect(await fake(memory, () => ended(true)).runs.failRound(claimed(), 'WORKER_TIMEOUT')).toBe(true);
    expect(await fake(memory, () => ended(false)).runs.failRound(claimed(), 'WORKER_TIMEOUT')).toBe(true);
    expect(await fake(memory, () => []).runs.failRound(claimed(), 'WORKER_TIMEOUT')).toBe(false);
    expect(memory.calls).toEqual([{ op: 'refund', vendorId: 'v1', key: `pm-${RUN}-round-1` }]);
    const { runs, calls } = fake(memory, () => ended(true));
    await runs.failRound(claimed(), 'INTERNAL');
    expect(calls[0]!.text).toContain('RETURNING r.id, r.vendor_id, target.round_id, (target.done_version IS NULL) AS refund');
  });

  it('a cancel, an expiry and the approve\'s end refund the round the run was working on; a run without a round or a vendor gives nothing back', async () => {
    const memory = new MemoryCharge();
    const store = fake(memory, () => [
      { id: RUN, vendor_id: 'v1', round_id: 'round-1', refund: true },
      { id: 'idle', vendor_id: 'v1', round_id: null, refund: false },
      { id: 'gone', vendor_id: null, round_id: 'round-9', refund: true },
    ]);
    await store.runs.cancelUnscoped({ runId: RUN }, 'ADMIN');
    await store.runs.endDueRuns(10);
    await store.runs.endAfterApproval(RUN, store.tx);
    expect(memory.calls.map((call) => [call.op, call.key])).toEqual([['refund', `pm-${RUN}-round-1`], ['refund', `pm-${RUN}-round-1`], ['refund', `pm-${RUN}-round-1`]]);
    // The refund is decided in the statement: the round made no READY version.
    const cancel = store.calls[0]!.text;
    expect(cancel).toContain('WITH prior AS ( SELECT r.id, r.vendor_id, r.round_id, ((jsonb_array_length(r.round_tasks) = 0 AND r.round_calls = 0) OR r.status = \'WAITING_BUDGET\') AS unstarted');
    // A cancel by the system refunds whether or not the round started a paid call (owner 2026-12-14: only the vendor's own is
    // held to it; OC-36: and the ends the vendor causes. The real rule is run in `photo-model-runs.db-check.ts`).
    expect(cancel).toContain("(cancelled.round_id IS NOT NULL AND NOT EXISTS ( SELECT 1 FROM photo_model_versions fv WHERE fv.run_id = cancelled.id AND fv.round_id = cancelled.round_id AND fv.status = 'READY')) AND (unstarted OR NOT (");
    expect(store.calls[1]!.text).toContain('SELECT r.id, r.vendor_id, r.round_id, CASE');
    expect(store.calls[1]!.text).toContain("(ended.round_id IS NOT NULL AND NOT EXISTS ( SELECT 1 FROM photo_model_versions fv WHERE fv.run_id = ended.id AND fv.round_id = ended.round_id AND fv.status = 'READY')) AND (unstarted OR NOT (reason IN ('SET_REPLACED', 'PRODUCT_GONE', 'CONSENT_WITHDRAWN') OR (reason = 'EVIDENCE_GONE' AND NOT ran_out)))) AS refund");
  });

  it('owner 2026-12-14: the vendor\'s own cancel refunds only a round that started no paid call (no FAST task, no DETAILED agent call)', async () => {
    const memory = new MemoryCharge();
    const store = fake(memory, (call) => (call.text.startsWith('WITH prior AS') ? [{ id: RUN, vendor_id: 'v1', round_id: 'round-1', refund: false }] : undefined));
    expect(await store.runs.cancelForVendor('v1', RUN)).toBe(true);
    const cancel = store.calls.find((call) => call.text.startsWith('WITH prior AS'))!.text;
    expect(cancel).toContain('RETURNING r.id, prior.vendor_id, prior.round_id, prior.unstarted');
    expect(cancel).toContain("AND fv.status = 'READY')) AND (unstarted OR NOT true)) AS refund");
    // The statement said "started": nothing is given back.
    expect(memory.calls).toEqual([]);
    const unstarted = fake(memory, (call) => (call.text.startsWith('WITH prior AS') ? [{ id: RUN, vendor_id: 'v1', round_id: 'round-2', refund: true }] : undefined));
    await unstarted.runs.cancelForVendor('v1', RUN);
    expect(memory.calls).toEqual([{ op: 'refund', vendorId: 'v1', key: `pm-${RUN}-round-2` }]);
  });
});
