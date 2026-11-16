import { randomUUID } from 'node:crypto';
import type { CheckRow, CheckTable } from '@keyif/photo-model';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AiRequest } from '../ai/ai.types';
import { AiError } from '../ai/ai.errors';
import {
  TABLE_DRAFT, TABLE_FRAME_ANSWER, TABLE_PHOTO_FRAME_ANSWER, TABLE_PHOTO_FRAME_CONTRADICTS, TABLE_PHOTO_FRAME_ONE_VIEW, TABLE_PHOTO_U_ANSWER, TABLE_SCAN_ROW, TABLE_SIZE,
} from './__fixtures__/frame-fixtures';
import { TABLE_LANDMARK_ANSWER } from './__fixtures__/landmark-fixtures';
import { PHOTO_FRAME_SCHEMA } from './prompts';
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
 *
 * Part 8b (plan rule 35): the blocks above run with `PHOTO_MODEL_FRAME_FROM_PHOTOS` off (the default) and are its flag-off
 * cases. The last blocks turn it on: the frame is traced in the photos and fitted to the box (`frame-photos.ts`), with the
 * hand-worked answers of `frame-fixtures.ts`.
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

function setup(options: { script?: AiStep[]; frameFromPhotos?: boolean } = {}) {
  const store = new MemoryRunStore({ productId: randomUUID(), vendorId: VENDOR, evidenceId: randomUUID(), scanAssetId: null });
  // A usable scan measure on the row (a run stored before rule 32(f)): never read.
  store.scanMeasure = TABLE_SCAN_ROW;
  // Part 8b: a run started with the flag on is enrolled with pm-8 (`photoModelPromptVersion`).
  if (options.frameFromPhotos) store.promptVersion = 'pm-8';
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
  const { runner } = runnerWith({ store: store.asStore, ai, jobs, storage, builder, world, frameFromPhotos: options.frameFromPhotos === true });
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

// ------------------------------------------------------------------------------------- part 8b: PHOTO_MODEL_FRAME_FROM_PHOTOS on

const imagesOf = (call: AiRequest<unknown>) => call.messages[0]!.content.filter((block) => block.type === 'image').length;

describe('part 8b (flag on): a first round measures its thin frame against the photos', () => {
  it('BUILD -> FRAME: one frame call with the traced schema and the photos only (no map); the bars replace the drafted leg; the frame reads as measured', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_PHOTO_FRAME_ANSWER], frameFromPhotos: true });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft', '+frame']);
    // The frame call at medium (the first paid trial ran out of tokens thinking at high); the draft stays at high.
    expect(t.ai.calls[1]).toMatchObject({ maxTokens: 32_000, timeoutMs: 365_000, schema: PHOTO_FRAME_SCHEMA, effort: 'medium' });
    expect(t.ai.calls[0]).toMatchObject({ effort: 'high' });
    expect(t.ai.calls[0]!.schema).toBeUndefined();
    // Four photos (the close-up travels as evidence), no other image.
    expect(imagesOf(t.ai.calls[1]!)).toBe(4);
    const text = textOf(t.ai.calls[1]!);
    // pm-8: each photo's size as stored in the fake set (64 × 64), the rule per axis spelt out.
    expect(text).toMatch(/- Photo 0: the front, straight on; 64 × 64 pixels \(square\): x = 1000 × pixels from the left \/ 64, y = 1000 × pixels from the top \/ 64; a point 32 pixels down is y = 500\n- Photo 1: from the front left corner; 64 × 64 pixels[^\n]*\n- Photo 2: one side, straight on; 64 × 64 pixels/);
    expect(text).toContain('- part top: top, x 0..1800, y 720..760, z 0..990 mm');
    expect(text).toContain('more than 54 mm');
    expect(text).not.toMatch(/scan|landmark/i);
    expect(draftOf(t).cylinders.map((c) => c.id)).toEqual(['front_leg', 'back_leg']);
    expect(frameOf(t)).toMatchObject({ schemaVersion: 1, applied: true, source: 'PHOTOS', fixed: false, removed: ['leg'], pieces: 4, feet: 0, refused: [] });
    // The check thread gets the ends of the bars as built: all four held.
    expect(t.checks[0]).toMatchObject({ framePresent: true, scan: null });
    expect(t.checks[0]!.connections!.ends).toHaveLength(4);
    expect(t.checks[0]!.connections!.ends.every((end) => end.touches !== null && end.problem === null)).toBe(true);
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK', detail: { outcome: 'MEASURED', source: 'PHOTOS' } });
    expect(rowOf(t, 'COUNT_DIFFERS')).toMatchObject({ level: 'OK', detail: { counted: [] } });
    expect((await vendorView(t)).checks.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
  });

  it('one view only: sent back once, still one view: the drafted frame stays, flagged ONE_VIEW (the vendor reads FRAME_LAYER_FAILED)', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_PHOTO_FRAME_ONE_VIEW, TABLE_PHOTO_FRAME_ONE_VIEW], frameFromPhotos: true });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft', '+frame', '+frameFix']);
    expect(textOf(t.ai.calls[2]!)).toContain('bar front_leg could not be built: point 1 is seen in 1 fitted photo (0); every point needs two');
    expect(draftOf(t).cylinders.map((c) => c.id)).toEqual(['leg']);
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'ONE_VIEW' });
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', detail: { frameLayer: 'ONE_VIEW' } });
    // The frame answer's question is asked on the drafted frame's version (the task tells the model to ask instead of dropping a bar).
    expect(t.store.versions.at(-1)!.questions).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'MODEL_BAR_PRESENT' })]));
    expect((await vendorView(t)).checks.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', reason: 'FRAME_LAYER_FAILED' });
  });

  it('contradictory views: the fix is told each photo\'s error; a fixed answer is built and kept as fixed', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_PHOTO_FRAME_CONTRADICTS, TABLE_PHOTO_FRAME_ANSWER], frameFromPhotos: true });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft', '+frame', '+frameFix']);
    expect(textOf(t.ai.calls[2]!)).toMatch(/bar back_leg could not be built: the photos disagree on point 2 by up to \d+ mm \(photo 0: \d+ mm, photo 1: \d+ mm, photo 2: \d+ mm; at most 54 mm\)/);
    expect(t.ai.calls[2]).toMatchObject({ schema: PHOTO_FRAME_SCHEMA, effort: 'medium' });
    expect(frameOf(t)).toMatchObject({ applied: true, source: 'PHOTOS', fixed: true, refused: [] });
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
  });

  it('a contradiction the fix keeps: the bar is refused VIEWS_DISAGREE, its end is a FRAME_END_LOOSE input, the frame reads as not measured', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_PHOTO_FRAME_CONTRADICTS, TABLE_PHOTO_FRAME_CONTRADICTS], frameFromPhotos: true });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(frameOf(t)).toMatchObject({ applied: true, refused: [{ id: 'back_leg', code: 'VIEWS_DISAGREE' }] });
    expect(t.checks[0]!.connections!.ends).toEqual(expect.arrayContaining([expect.objectContaining({ bar: 'back_leg', touches: null, problem: 'the bar could not be built (VIEWS_DISAGREE)' })]));
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', detail: { frameLayer: 'BARS_REFUSED' } });
    expect((await vendorView(t)).checks.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ reason: 'NOT_MEASURED' });
  });

  it('a refused frame call keeps the drafted frame (CALL_FAILED), as part 8', async () => {
    const t = setup({ script: [TABLE_DRAFT, new AiError('AI_REFUSAL')], frameFromPhotos: true });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.failureCode).toBeNull();
    expect(draftOf(t).cylinders.map((c) => c.id)).toEqual(['leg']);
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'CALL_FAILED' });
  });

  it('a set with one frame-view photo makes no frame call: ONE_VIEW', async () => {
    const t = setup({ script: [TABLE_DRAFT], frameFromPhotos: true });
    t.world.slots = ['FRONT', 'CLOSEUP', 'CLOSEUP', 'CLOSEUP'];
    // The required slots are checked at PREPARE; the run here was prepared with them and the set's slots changed since.
    t.store.step = 'BUILD';
    t.store.status = 'PENDING';
    t.store.work = { photoPlan: { photos: [0, 1, 2, 3], edge: 1280 }, draft: structuredClone(TABLE_DRAFT) };
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.ai.calls).toHaveLength(0);
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'ONE_VIEW' });
  });
});

describe('part 8b: the flag and the run\'s prompt version', () => {
  it('flag on, but the run was enrolled before it (pm-4): no frame call, the drafted frame as with the flag off', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_PHOTO_FRAME_ANSWER], frameFromPhotos: true });
    t.store.promptVersion = 'pm-4';
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft']);
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'NO_SCAN' });
  });

  it('a pm-8 run with the flag turned off again (the kill switch): no frame call', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_PHOTO_FRAME_ANSWER] });
    t.store.promptVersion = 'pm-8';
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft']);
  });

  it('a run enrolled with pm-6 (box corners) or pm-7 (marks without each photo\'s units) makes no further frame call, the flag on', async () => {
    for (const version of ['pm-6', 'pm-7']) {
      const t = setup({ script: [TABLE_DRAFT, TABLE_PHOTO_FRAME_ANSWER], frameFromPhotos: true });
      t.store.promptVersion = version;
      expect(await t.tick()).toEqual(['waiting-worker']);
      expect(t.store.notes, version).toEqual(['+draft']);
      expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'NO_SCAN' });
    }
  });

  it('a run enrolled with pm-5 (before the pinhole cameras) makes no further frame call, the flag on: its texts are gone', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_PHOTO_FRAME_ANSWER], frameFromPhotos: true });
    t.store.promptVersion = 'pm-5';
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft']);
  });
});

describe('part 8b (flag on): the real build and check threads', () => {
  const real = (script: AiStep[]) => {
    const store = new MemoryRunStore({ productId: randomUUID(), vendorId: VENDOR, evidenceId: randomUUID(), scanAssetId: null });
    store.promptVersion = 'pm-8';
    const world: FakeWorld = {
      product: { id: store.ids.productId, vendorId: VENDOR, name: 'Masa', category: 'Masa', ...TABLE_SIZE, object: true, vendorApproved: true },
      allowed: true, consent: true, setId: store.ids.evidenceId, slots: ['FRONT', 'DIAGONAL_LEFT', 'SIDE'], frames: photos.slice(0, 3), framesGone: false,
    };
    const ai = fakeAi(script);
    const { runner } = runnerWith({ store: store.asStore, ai, jobs: fakeJobs(), storage: fakeStorage(), builder: new ThreadedPhotoModelBuilder(), world, frameFromPhotos: true });
    return { store, ai, runner };
  };
  const rows = (store: MemoryRunStore) => store.versions.at(-1)!.input.checks as CheckRow[];

  it('the four straight legs: built, every end held (FRAME_END_LOOSE OK, 4 ends), measured from the photos, no part pierced', async () => {
    const { store, ai, runner } = real([TABLE_DRAFT, TABLE_PHOTO_FRAME_ANSWER]);
    expect((await runner.runOnce()).outcomes).toEqual(['waiting-worker']);
    expect(store.notes).toEqual(['+draft', '+frame']);
    expect(ai.calls).toHaveLength(2);
    expect(store.versions.at(-1)!.input.frame).toMatchObject({ applied: true, source: 'PHOTOS', pieces: 4 });
    expect(rows(store).find((row) => row.code === 'FRAME_END_LOOSE')).toMatchObject({ level: 'OK', detail: { ends: 4, count: 0 } });
    expect(rows(store).find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
    expect(rows(store).find((row) => row.code === 'COUNT_DIFFERS')).toMatchObject({ level: 'OK' });
    expect(rows(store).find((row) => row.code === 'PARTS_INTERSECT')).toMatchObject({ level: 'OK' });
  }, 60_000);

  it('pm-7: the legs from the points the photos show (feet, leg tops, the top\'s corners): built, every end held, measured, no fix call', async () => {
    const { store, ai, runner } = real([TABLE_DRAFT, TABLE_LANDMARK_ANSWER]);
    expect((await runner.runOnce()).outcomes).toEqual(['waiting-worker']);
    expect(store.notes).toEqual(['+draft', '+frame']);
    expect(ai.calls).toHaveLength(2);
    const frame = store.versions.at(-1)!.input.frame as { photos: { cameras: { fit: string }[]; landmarks: unknown[] } };
    expect(frame).toMatchObject({ applied: true, source: 'PHOTOS', pieces: 4, floorContacts: 4, refused: [] });
    expect(frame.photos.cameras.map((cam) => cam.fit)).toEqual(['LANDMARKS', 'LANDMARKS', 'LANDMARKS']);
    expect(frame.photos.landmarks).toHaveLength(12);
    expect(rows(store).find((row) => row.code === 'FRAME_END_LOOSE')).toMatchObject({ level: 'OK', detail: { ends: 4, count: 0 } });
    expect(rows(store).find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
  }, 60_000);

  it('pm-7: the fix answers with the changed bar only; it is put over the first answer, built, and the merged answer is kept as fixed', async () => {
    // The first answer traces the back leg's top end 150 of 1000 away from the leg top it names in every photo.
    const off = { ...TABLE_LANDMARK_ANSWER, bars: TABLE_LANDMARK_ANSWER.bars.map((bar) => (bar.id === 'back_leg' ? { ...bar, traces: bar.traces.map((t) => ({ ...t, points: [t.points[0]!, { x: t.points[1]!.x, y: Math.max(0, t.points[1]!.y - 150) }] })) } : bar)) };
    const patch = { topology: '', points: [], views: [], bars: [TABLE_LANDMARK_ANSWER.bars[1]], questions: [], uncertain: [] };
    const { store, ai, runner } = real([TABLE_DRAFT, off, patch]);
    expect((await runner.runOnce()).outcomes).toEqual(['waiting-worker']);
    expect(store.notes).toEqual(['+draft', '+frame', '+frameFix']);
    const fixText = (ai.calls[2]!.messages[0]!.content.at(-1) as { text: string }).text;
    expect(fixText).toMatch(/bar back_leg could not be built: its to end is traced up to \d+ mm from point top_bl/);
    expect(fixText).toContain('holding only what you change');
    expect(store.versions.at(-1)!.input.frame).toMatchObject({ applied: true, source: 'PHOTOS', fixed: true, pieces: 4, refused: [] });
    expect(rows(store).find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
  }, 60_000);

  it('a U bar on each side: no fix call, FRAME_END_LOOSE and COUNT_DIFFERS OK, the frame measured', async () => {
    const { store, runner } = real([TABLE_DRAFT, TABLE_PHOTO_U_ANSWER]);
    expect((await runner.runOnce()).outcomes).toEqual(['waiting-worker']);
    expect(store.notes).toEqual(['+draft', '+frame']);
    expect(store.versions.at(-1)!.input.frame).toMatchObject({ applied: true, source: 'PHOTOS', floorContacts: 4, refused: [] });
    expect(rows(store).find((row) => row.code === 'FRAME_END_LOOSE')).toMatchObject({ level: 'OK' });
    expect(rows(store).find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
    expect(rows(store).find((row) => row.code === 'COUNT_DIFFERS')).toMatchObject({ level: 'OK' });
  }, 60_000);
});

describe('part 8b (flag on): a FRAME correction runs as FRAME again', () => {
  it('PREPARE -> FRAME: the stated count is sent back once, version of layer FRAME, ranAs FRAME, COUNT_DIFFERS FAIL from the vendor\'s count only', async () => {
    const t = setup({ script: [TABLE_PHOTO_FRAME_ANSWER, TABLE_PHOTO_FRAME_ANSWER], frameFromPhotos: true });
    const base = withBase(t);
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'Üç ayak var', photo: null, render: null, counts: { LEGS: 3 } }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+frame', '+frameFix']);
    expect(t.ai.calls.every((call) => call.schema === PHOTO_FRAME_SCHEMA)).toBe(true);
    expect(textOf(t.ai.calls[0]!)).toContain('<corrections>\n1. Üç ayak var\n</corrections>');
    expect(textOf(t.ai.calls[0]!)).toContain('exactly 3 pieces of the frame reach the floor');
    expect(textOf(t.ai.calls[1]!)).toContain('the stated count of legs is exactly 3');
    expect(frameOf(t)).toMatchObject({ applied: true, source: 'PHOTOS', fixed: true });
    expect(rowOf(t, 'COUNT_DIFFERS')).toMatchObject({ level: 'FAIL', detail: { count: 1, counted: [{ key: 'LEGS', source: 'VENDOR', stated: 3, built: 4 }] } });
    expect(rowOf(t, 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'OK' });
    expect(rowOf(t, 'PARTS_REMOVED')).toMatchObject({ level: 'OK' });
    const view = await vendorView(t);
    expect(view).toMatchObject({ layer: 'FRAME', ranAs: 'FRAME' });
    expect(view.checks.find((row) => row.code === 'COUNT_DIFFERS')).toMatchObject({ level: 'FAIL', action: 'CORRECT', sources: ['STATED'] });
  });

  it('a FRAME correction on legs that are not thin bars still runs as PARTS, with the reason', async () => {
    const thick = structuredClone(TABLE_DRAFT) as { cylinders: Record<string, unknown>[] };
    thick.cylinders[0]!.radiusFrom = 30;
    thick.cylinders[0]!.radiusTo = 30;
    const moved = structuredClone(thick);
    moved.cylinders[0]!.to = { x: 220, y: 720, z: 180 };
    const t = setup({ script: [{ plan: [], revised: moved, questions: [] }], frameFromPhotos: true });
    const base = withBase(t, thick);
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'Ayaklar daha içeride', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+revise']);
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'BAR_TOO_THICK', ranAs: 'PARTS' });
  });
});
