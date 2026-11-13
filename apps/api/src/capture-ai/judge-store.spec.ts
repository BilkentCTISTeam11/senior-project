import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import { CaptureJudgeStore, type ClaimedJudgement } from './judge-store';

/**
 * OC-08 08b-1: the store's decisions around its SQL, against a recording fake client (the statements themselves run in the
 * e2e, test/capture-judge.e2e.ts): caps before the insert, the conflict, the supersede, the lease guards.
 */
type Call = { text: string; values: unknown[] };
const textOf = (strings: TemplateStringsArray | { strings?: string[]; sql?: string }, values: unknown[]): Call => {
  const parts = Array.isArray(strings) ? strings : ((strings as { strings?: string[] }).strings ?? [String((strings as { sql?: string }).sql)]);
  // Nested Prisma.sql fragments render as their own text.
  const flat = values.map((value) => (value && typeof value === 'object' && 'strings' in (value as object) ? (value as { strings: string[] }).strings.join('?') : value));
  return { text: parts.join('?').replace(/\s+/g, ' '), values: flat };
};

function fakeClient(answers: { counts?: Record<string, number>; inserted?: boolean; changed?: number } = {}) {
  const calls: Call[] = [];
  const query = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const call = textOf(strings, values);
    calls.push(call);
    if (call.text.includes('AS vendor')) return [{ vendor: answers.counts?.vendor ?? 0, product: answers.counts?.product ?? 0 }];
    if (call.text.includes('AS admin')) return [{ admin: answers.counts?.admin ?? 0 }];
    if (call.text.includes('INSERT INTO capture_judgements')) return answers.inserted === false ? [] : [{ id: values[0] }];
    return [];
  });
  const execute = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => { calls.push(textOf(strings, values)); return answers.changed ?? 1; });
  const tx = { $queryRaw: query, $executeRaw: execute };
  const prisma = { ...tx, $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)) } as unknown as PrismaService;
  return { store: new CaptureJudgeStore(prisma), calls };
}

const base = { assetId: 'a1', rootAssetId: 'a1', evidenceId: 'e1', promptVersion: 'judge-v1', vendorId: 'v1', productId: 'p1' };

describe('CaptureJudgeStore.enrol', () => {
  it.each([[{ vendor: 10, product: 0 }], [{ vendor: 2, product: 3 }]])('an AUTO row over a daily cap %j is not inserted', async (counts) => {
    const { store, calls } = fakeClient({ counts });
    expect(await store.enrol({ ...base, trigger: 'AUTO' })).toEqual({ kind: 'CAPPED' });
    expect(calls[0]!.text).toContain('pg_advisory_xact_lock');
    expect(calls.find((call) => call.text.includes('AS vendor'))!.text).toMatch(/"trigger" = 'AUTO' AND j.status <> 'SKIPPED' AND j.created_at >= \?/);
    expect(calls.some((call) => call.text.includes('INSERT'))).toBe(false);
  });

  it('an AUTO row under the caps is inserted with ON CONFLICT DO NOTHING, its operation id judge-<id>', async () => {
    const { store, calls } = fakeClient({ counts: { vendor: 9, product: 2 } });
    const outcome = await store.enrol({ ...base, trigger: 'AUTO' });
    expect(outcome.kind).toBe('INSERTED');
    const insert = calls.find((call) => call.text.includes('INSERT'))!;
    expect(insert.text).toContain('ON CONFLICT DO NOTHING');
    expect(insert.values[0]).toBe(outcome.kind === 'INSERTED' ? outcome.id : undefined);
    expect(insert.values).toContain(`judge-${insert.values[0]}`);
    // A root's own row supersedes nothing.
    expect(calls.some((call) => call.text.includes('SUPERSEDED'))).toBe(false);
  });

  it('a conflict (a PENDING row of the asset, or this AUTO row already there) inserts nothing and runs no callback', async () => {
    const { store } = fakeClient({ inserted: false });
    const onInserted = vi.fn();
    expect(await store.enrol({ ...base, trigger: 'ADMIN', requestedById: 'admin', onInserted })).toEqual({ kind: 'CONFLICT' });
    expect(onInserted).not.toHaveBeenCalled();
  });

  it('an ADMIN row: only the per-asset cap of 3 applies; its audit callback runs in the same transaction', async () => {
    const capped = fakeClient({ counts: { admin: 3, vendor: 0 } });
    expect(await capped.store.enrol({ ...base, trigger: 'ADMIN', requestedById: 'admin' })).toEqual({ kind: 'CAPPED' });
    const open = fakeClient({ counts: { admin: 2, vendor: 99, product: 99 } });
    const onInserted = vi.fn();
    expect((await open.store.enrol({ ...base, trigger: 'ADMIN', requestedById: 'admin', onInserted })).kind).toBe('INSERTED');
    expect(onInserted).toHaveBeenCalledOnce();
    expect(open.calls.some((call) => call.text.includes('AS vendor'))).toBe(false);
  });

  it('a repair child\'s row supersedes its root\'s PENDING row, unless that one is under a live lease', async () => {
    const { store, calls } = fakeClient();
    await store.enrol({ ...base, assetId: 'child', rootAssetId: 'root', trigger: 'AUTO' });
    const supersede = calls.find((call) => call.text.includes('SUPERSEDED'))!;
    expect(supersede.values).toEqual(['root']);
    expect(supersede.text).toContain("status = 'PENDING' AND (lease_until IS NULL OR lease_until < now())");
  });
});

describe('CaptureJudgeStore writes after a claim', () => {
  const claimed: ClaimedJudgement = { id: 'j1', assetId: 'a1', rootAssetId: 'a1', evidenceId: 'e1', trigger: 'AUTO', attempts: 1, leaseToken: 'tok', createdAt: new Date() };
  it.each([
    ['release', (s: CaptureJudgeStore) => s.release(claimed, { countAttempt: false, afterMs: 60_000, code: 'AI_BUSY' })],
    ['fail', (s: CaptureJudgeStore) => s.fail(claimed, 'AI_REFUSAL')],
    ['skip', (s: CaptureJudgeStore) => s.skip(claimed, 'EVIDENCE_GONE')],
    ['setInputsHash', (s: CaptureJudgeStore) => s.setInputsHash(claimed, 'h')],
    ['finish', (s: CaptureJudgeStore) => s.finish(claimed, { score: 1, layout: null, detail: 2, materials: 3, flaws: [], advice: [], noteTr: '' }, 'm', 'c')],
  ] as const)('%s is guarded by id, lease token and PENDING, and reports a lost lease', async (_name, write) => {
    const held = fakeClient({ changed: 1 });
    expect(await write(held.store)).toBe(true);
    const call = held.calls[0]!;
    expect(call.text).toMatch(/WHERE id = \? AND lease_token = \? AND status = 'PENDING'$/);
    expect(call.values.slice(-2)).toEqual(['j1', 'tok']);
    const lost = fakeClient({ changed: 0 });
    expect(await write(lost.store)).toBe(false);
  });
  it('a release that does not count gives the claim\'s attempt back; one that counts keeps it', async () => {
    const back = fakeClient();
    await back.store.release(claimed, { countAttempt: false, afterMs: 120_000, code: 'LINEAGE_PROCESSING' });
    expect(back.calls[0]!.values.slice(0, 2)).toEqual([1, 120]);
    const kept = fakeClient();
    await kept.store.release(claimed, { countAttempt: true, afterMs: 900_000, code: 'AI_TIMEOUT' });
    expect(kept.calls[0]!.values.slice(0, 2)).toEqual([0, 900]);
  });
  it('the claim takes the lease and counts the attempt in one statement, with SKIP LOCKED and an attempt left', async () => {
    const { store, calls } = fakeClient();
    expect(await store.claim()).toBeNull();
    expect(calls[0]!.text).toContain('attempts = attempts + 1');
    expect(calls[0]!.text).toContain('FOR UPDATE SKIP LOCKED');
    expect(calls[0]!.text).toContain('attempts < 2');
  });
});
