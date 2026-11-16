import { randomUUID } from 'node:crypto';
import type { CheckRow, CheckTable } from '@keyif/photo-model';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AiRequest } from '../ai/ai.types';
import { TABLE_DRAFT, TABLE_FRAME_ANSWER, TABLE_SCAN_ROW, TABLE_SIZE } from './__fixtures__/frame-fixtures';
import { MemoryRunStore } from './__fixtures__/memory-run-store';
import { ThreadedPhotoModelBuilder } from './photo-model-builder';
import { vendorVersionOf } from './vendor-projection';
import { fakeAi, fakeBuilder, fakeJobs, fakeStorage, runnerWith, testPhoto, testRender, testTable, type AiStep, type FakeWorld } from './__fixtures__/runner-fakes';
import { tableOfRows } from './round-checks';
import { PHOTO_MODEL_VIEWS } from './storage-keys';

/**
 * OC-10a part 8, after plan rule 32(f) (2026-11-16): object capture and the photo route are separate workflows, and a scan is
 * never the photo route's measurement. The frame layer needs a scan's landmarks, so the runner never reaches it: a thin frame
 * stays as drafted from the photos (FRAME_UNMEASURED, NOT_CHECKED) and a FRAME correction always runs as a PARTS round
 * restricted to the frame's parts. Every run here carries the table's usable scan measure on its row (as a run stored before
 * the rule may), to show that the runner never reads it. The frame layer's own pure functions keep their tests in
 * `frame-layer.spec.ts` and `frame.spec.ts`; its runner tests (the frame call, its fix, the kept answers) were removed with the
 * path that reached them (git history: 5881eec8 and its reviews).
 */
let photos: Buffer[];
let render: Buffer;
beforeAll(async () => {
  photos = await Promise.all(['#e9e4da', '#b0a090', '#404040', '#806040'].map((colour) => testPhoto(colour, 96)));
  render = await testRender('#777777', 96);
});

const VENDOR = randomUUID();
const sha = (index: number) => index.toString(16).padStart(2, '0').repeat(32);

/** The fake builder's table as the real one has it for a framed draft without a scan: the frame is not measured. */
const frameTable = (): CheckTable => {
  const rows: CheckRow[] = [
    ...testTable().rows,
    { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', independent: 'no', calibrated: true, question: false, reshoot: false, detail: { outcome: 'UNMEASURED', reason: 'NO_SCAN' } },
  ];
  return tableOfRows(rows);
};

interface CheckInput { framePresent: boolean; connections: { ends: { bar: string; touches: string | null; problem: string | null }[] } | null; scan: unknown }

function setup(options: { script?: AiStep[] } = {}) {
  const store = new MemoryRunStore({ productId: randomUUID(), vendorId: VENDOR, evidenceId: randomUUID(), scanAssetId: null });
  // A usable scan measure on the row (a run stored before rule 32(f)): never read.
  store.scanMeasure = TABLE_SCAN_ROW;
  const world: FakeWorld = {
    product: { id: store.ids.productId, vendorId: VENDOR, name: 'Masa', category: 'Masa', ...TABLE_SIZE, object: true, vendorApproved: true },
    allowed: true, consent: true, setId: store.ids.evidenceId, slots: ['FRONT', 'DIAGONAL_LEFT', 'SIDE', 'CLOSEUP'], frames: photos, framesGone: false,
  };
  const ai = fakeAi(options.script ?? []);
  const jobs = fakeJobs();
  const storage = fakeStorage();
  const builder = fakeBuilder();
  builder.table = frameTable();
  const checks: CheckInput[] = [];
  builder.check = async (input) => { checks.push(input as unknown as CheckInput); builder.checks++; return builder.table; };
  const { runner } = runnerWith({ store: store.asStore, ai, jobs, storage, builder, world });
  const tick = async () => (await runner.runOnce()).outcomes;
  return { store, world, ai, jobs, storage, builder, runner, tick, checks };
}

/** A run with one rendered version of the table (the base), its renders stored, READY. */
function withBase(t: ReturnType<typeof setup>, draft: Record<string, unknown> = TABLE_DRAFT): string {
  const id = t.store.addReadyVersion(structuredClone(draft), [0, 1, 2, 3].map(sha), { renders: true, checks: [] });
  for (const view of PHOTO_MODEL_VIEWS) t.storage.objects.set(t.store.versions.at(-1)!.renders!.find((entry) => entry.view === view)!.key, render);
  t.store.status = 'READY';
  t.store.step = 'READY';
  t.store.roundId = null;
  return id;
}

const textOf = (call: AiRequest<unknown>): string => (call.messages[0]!.content.at(-1) as { text: string }).text;
const rowsOf = (t: ReturnType<typeof setup>) => t.store.versions.at(-1)!.input.checks as CheckRow[];
const rowOf = (t: ReturnType<typeof setup>, code: string) => rowsOf(t).find((row) => row.code === code);
const frameOf = (t: ReturnType<typeof setup>) => t.store.versions.at(-1)!.input.frame as Record<string, unknown> | null;
const draftOf = (t: ReturnType<typeof setup>) => t.store.versions.at(-1)!.input.draft as { cylinders: { id: string }[] };
/** The vendor's view of the run's newest version, read back through the store the way the service reads it. */
const vendorView = async (t: ReturnType<typeof setup>) => {
  const [newest] = await t.store.asStore.versionsOfRunUnscoped(t.store.id);
  return vendorVersionOf(t.store.ids.productId, newest!, true, 0);
};

describe('plan rule 32(f): a first round with a thin frame', () => {
  it('no frame call although the row holds a usable scan measure: the drafted frame is the version\'s, FRAME_UNMEASURED says NO_SCAN, the checks get no scan', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_FRAME_ANSWER] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft']);
    expect(t.ai.calls).toHaveLength(1);
    expect(t.store.versions).toHaveLength(1);
    expect(draftOf(t).cylinders.map((c) => c.id)).toEqual(['leg']);
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'NO_SCAN' });
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', detail: { frameLayer: 'NO_SCAN' } });
    expect(t.checks).toHaveLength(1);
    expect(t.checks[0]).toMatchObject({ framePresent: true, connections: null, scan: null });
    expect(t.jobs.jobs.map((job) => job.type)).toEqual(['photo-model-render']);
    // The vendor reads a reason that suggests no scan.
    expect((await vendorView(t)).checks.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', reason: 'NOT_MEASURED', action: 'NONE' });
  });

  it('a draft without a frame never reaches FRAME and its rows are as before', async () => {
    const plain = structuredClone(TABLE_DRAFT) as { cylinders: unknown[] };
    plain.cylinders = [];
    const t = setup({ script: [plain] });
    t.builder.table = tableOfRows(testTable().rows);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft']);
    expect(frameOf(t)).toBeNull();
    expect(t.checks[0]).toMatchObject({ framePresent: false, connections: null, scan: null });
  });
});

describe('plan rule 32(f): the real build and check threads on the drafted table', () => {
  it('the drafted table builds; its check table has the size unchecked and the frame unmeasured, although the row holds a usable scan measure', async () => {
    const store = new MemoryRunStore({ productId: randomUUID(), vendorId: VENDOR, evidenceId: randomUUID(), scanAssetId: null });
    store.scanMeasure = TABLE_SCAN_ROW;
    const world: FakeWorld = {
      product: { id: store.ids.productId, vendorId: VENDOR, name: 'Masa', category: 'Masa', ...TABLE_SIZE, object: true, vendorApproved: true },
      allowed: true, consent: true, setId: store.ids.evidenceId, slots: ['FRONT', 'DIAGONAL_LEFT', 'SIDE'], frames: photos.slice(0, 3), framesGone: false,
    };
    const ai = fakeAi([TABLE_DRAFT, TABLE_FRAME_ANSWER]);
    const { runner } = runnerWith({ store: store.asStore, ai, jobs: fakeJobs(), storage: fakeStorage(), builder: new ThreadedPhotoModelBuilder(), world });
    expect((await runner.runOnce()).outcomes).toEqual(['waiting-worker']);
    expect(store.notes).toEqual(['+draft']);
    const version = store.versions.at(-1)!;
    expect(version.input.frame).toEqual({ schemaVersion: 1, applied: false, why: 'NO_SCAN' });
    const rows = version.input.checks as CheckRow[];
    expect(rows.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED' });
    expect(rows.find((row) => row.code === 'SIZE_UNCHECKED')).toMatchObject({ level: 'NOT_CHECKED' });
    expect(rows.some((row) => row.code === 'SIZE_MISMATCH')).toBe(false);
  }, 60_000);
});

describe('plan rule 32(f): a FRAME correction always runs as PARTS', () => {
  it('the revise task, ranAs PARTS, and the version says the frame guarantee did not apply; only frame parts may change', async () => {
    const moved = structuredClone(TABLE_DRAFT) as { cylinders: Record<string, unknown>[]; boxes: Record<string, unknown>[] };
    moved.cylinders[0]!.to = { x: 220, y: 720, z: 180 };
    const t = setup({ script: [{ plan: [], revised: moved, questions: [] }] });
    const base = withBase(t);
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'Ayaklar daha içeride', photo: null, render: null, counts: { LEGS: 4 } }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+revise']);
    expect(t.ai.calls[0]).not.toHaveProperty('schema');
    expect(textOf(t.ai.calls[0]!)).toContain('These corrections are about the parts');
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'NO_SCAN', ranAs: 'PARTS' });
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', detail: { frameLayer: 'NO_SCAN', ranAs: 'PARTS' } });
    expect(rowOf(t, 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'OK' });
    // LEGS is never counted now: no frame is measured.
    expect(rowOf(t, 'COUNTS_UNCHECKED')).toMatchObject({ detail: { keys: ['LEGS'] } });
    expect(rowsOf(t).some((row) => row.code === 'COUNT_DIFFERS')).toBe(false);

    // The same round moving the top too: outside the frame, a FAIL.
    const both = structuredClone(moved);
    both.boxes[0]!.min = { x: 0, y: 700, z: 0 };
    const t2 = setup({ script: [{ plan: [], revised: both, questions: [] }] });
    const base2 = withBase(t2);
    t2.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base2, points: [{ text: 'x', photo: null, render: null, counts: null }] });
    await t2.tick();
    expect(rowOf(t2, 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'FAIL', detail: { parts: ['top'] } });
  });

  it('the vendor reads ranAs PARTS and a reason that suggests no scan, with a check table that has no FRAME_UNMEASURED row of its own (the stand-in builder\'s)', async () => {
    const moved = structuredClone(TABLE_DRAFT) as { cylinders: Record<string, unknown>[] };
    moved.cylinders[0]!.to = { x: 220, y: 720, z: 180 };
    const t = setup({ script: [{ plan: [], revised: moved, questions: [] }] });
    t.builder.table = tableOfRows(testTable().rows);
    const base = withBase(t);
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'Ayaklar daha içeride', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    const view = await vendorView(t);
    expect(view).toMatchObject({ layer: 'FRAME', ranAs: 'PARTS' });
    expect(view.checks.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', reason: 'NOT_MEASURED' });
  });

  it('review M1: a revise answer that leaves out a frame rail is a PARTS_REMOVED FAIL (frame parts may change, never vanish silently)', async () => {
    const rail = { id: 'rail', role: 'frame', section: 'round', from: { x: 60, y: 300, z: 60 }, to: { x: 60, y: 300, z: 930 }, radiusFrom: 10, radiusTo: 10, material: 'steel', mirror: 'x', repeat: { count: 1, step: { x: 0, y: 0, z: 0 } } };
    const railed = { ...structuredClone(TABLE_DRAFT), cylinders: [...(TABLE_DRAFT.cylinders as unknown[]), rail] };
    const without = structuredClone(TABLE_DRAFT) as { cylinders: Record<string, unknown>[] };
    without.cylinders[0]!.to = { x: 220, y: 720, z: 180 };
    const t = setup({ script: [{ plan: [], revised: without, questions: [] }] });
    const base = withBase(t, railed);
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'Ayaklar daha içeride', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+revise']);
    expect(rowOf(t, 'PARTS_REMOVED')).toMatchObject({ level: 'FAIL', detail: { parts: ['rail'] } });
    // The moved leg is the round's own layer: no change outside it.
    expect(rowOf(t, 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'OK' });
  });

  it('review of part 9, B1: an own author who withdrew ends the round unsent, and it is given back', async () => {
    const t = setup({ script: [] });
    const base = withBase(t);
    t.world.withdrawn = ['author-1'];
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'x', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['failed']);
    expect(t.store).toMatchObject({ status: 'READY', failureCode: 'CONSENT_WITHDRAWN', roundsUsed: 0 });
    expect(t.ai.calls).toHaveLength(0);
  });
});
