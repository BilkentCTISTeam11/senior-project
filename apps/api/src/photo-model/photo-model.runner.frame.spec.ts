import { randomUUID } from 'node:crypto';
import { PhotoModelBuildError, type CheckRow, type CheckTable } from '@keyif/photo-model';
import { beforeAll, describe, expect, it } from 'vitest';
import { AiError } from '../ai/ai.errors';
import type { AiRequest } from '../ai/ai.types';
import { TABLE_DRAFT, TABLE_FRAME_ANSWER, TABLE_FRAME_LOOSE, TABLE_FRAME_TWO_LEGS, TABLE_SCAN_BLOCKED, TABLE_SCAN_ROW, TABLE_SIZE } from './__fixtures__/frame-fixtures';
import { MemoryRunStore } from './__fixtures__/memory-run-store';
import { ThreadedPhotoModelBuilder } from './photo-model-builder';
import { vendorChecksOf, vendorVersionOf } from './vendor-projection';
import { builtOutput, during, fakeAi, fakeBuilder, fakeJobs, fakeStorage, runnerWith, testPhoto, testRender, testTable, unbuiltOutput, type AiStep, type FakeWorld } from './__fixtures__/runner-fakes';
import { FRAME_SCHEMA } from './prompts';
import { tableOfRows } from './round-checks';
import { hasScoreKey } from './run-state';
import { PHOTO_MODEL_VIEWS } from './storage-keys';

/**
 * OC-10a part 8: the frame layer step on a run held in memory, with a scripted client (no call leaves the process). The table
 * of part 4's measurement: a top on four thin steel legs, its scan's four feet. The same rounds run against the real stores in
 * `test/photo-model-runner.db-check.ts` (part 8 block).
 */
let photos: Buffer[];
let render: Buffer;
beforeAll(async () => {
  photos = await Promise.all(['#e9e4da', '#b0a090', '#404040', '#806040'].map((colour) => testPhoto(colour, 96)));
  render = await testRender('#777777', 96);
});

const VENDOR = randomUUID();
const sha = (index: number) => index.toString(16).padStart(2, '0').repeat(32);
const rect = { x: 0.1, y: 0.2, w: 0.5, h: 0.4 };

/** The fake builder's table, as the real one has it for a framed draft: FRAME_UNMEASURED says MEASURED for a usable scan. */
const frameTable = (): CheckTable => {
  const rows: CheckRow[] = [
    ...testTable().rows,
    { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'OK', independent: 'yes', calibrated: true, question: false, reshoot: false, detail: { outcome: 'MEASURED', reason: null } },
  ];
  return tableOfRows(rows);
};

interface CheckInput { framePresent: boolean; connections: { ends: { bar: string; touches: string | null; problem: string | null }[] } | null; scan: unknown }

function setup(options: { script?: AiStep[]; scan?: Record<string, unknown> | null; base?: Record<string, unknown>; baseFrame?: Record<string, unknown> | null } = {}) {
  const store = new MemoryRunStore({ productId: randomUUID(), vendorId: VENDOR, evidenceId: randomUUID(), scanAssetId: null });
  store.scanMeasure = options.scan === undefined ? TABLE_SCAN_ROW : options.scan;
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
  const built: Record<string, unknown>[] = [];
  const build = builder.build;
  builder.build = async (input, signal) => { built.push(input.draft as Record<string, unknown>); return build(input, signal); };
  builder.check = async (input) => { checks.push(input as unknown as CheckInput); builder.checks++; return builder.table; };
  const { runner, pause } = runnerWith({ store: store.asStore, ai, jobs, storage, builder, world });
  const tick = async () => (await runner.runOnce()).outcomes;
  return { store, world, ai, jobs, storage, builder, runner, tick, checks, built, pause };
}

/**
 * A first round at its start: PENDING at PREPARE. The run's row already holds the scan's measure and names no scan asset, so it
 * goes on to DRAFT at once (the scan job's own wait is part 7's spec); what FRAME reads is the measure on the row.
 */
const firstRound = (t: ReturnType<typeof setup>) => expect(t.store.ids.scanAssetId).toBeNull();

/** A run with one rendered version of the table (the base), its renders stored, READY. */
function withBase(t: ReturnType<typeof setup>, draft: Record<string, unknown> = TABLE_DRAFT, frame: Record<string, unknown> | null = null): string {
  const id = t.store.addReadyVersion(structuredClone(draft), [0, 1, 2, 3].map(sha), { renders: true, checks: [] });
  if (frame) t.store.versions.at(-1)!.input.frame = frame;
  for (const view of PHOTO_MODEL_VIEWS) t.storage.objects.set(t.store.versions.at(-1)!.renders!.find((entry) => entry.view === view)!.key, render);
  t.store.status = 'READY';
  t.store.step = 'READY';
  t.store.roundId = null;
  return id;
}

const AiErrorOf = (code: ConstructorParameters<typeof AiError>[0]) => new AiError(code);
const textOf = (call: AiRequest<unknown>): string => (call.messages[0]!.content.at(-1) as { text: string }).text;
const labelsOf = (call: AiRequest<unknown>): string[] => call.messages[0]!.content.filter((block) => block.type === 'text').map((block) => (block as { text: string }).text.slice(0, 24)).slice(0, -1);
const imagesOf = (call: AiRequest<unknown>) => call.messages[0]!.content.filter((block) => block.type === 'image') as { mediaType: string; cache?: true }[];
const rowsOf = (t: ReturnType<typeof setup>) => t.store.versions.at(-1)!.input.checks as CheckRow[];
const rowOf = (t: ReturnType<typeof setup>, code: string) => rowsOf(t).find((row) => row.code === code);
const frameOf = (t: ReturnType<typeof setup>) => t.store.versions.at(-1)!.input.frame as Record<string, unknown> | null;
const draftOf = (t: ReturnType<typeof setup>) => t.store.versions.at(-1)!.input.draft as { cylinders: { id: string }[]; boxes: unknown[]; questions?: unknown[] };

describe('part 8: a first round with a frame the scan can measure', () => {
  it('DRAFT, BUILD, FRAME in one claim: the frame call (structured output, the frame\'s limits, the map after the photos), the bars in place of the drafted legs, the version with its ends', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_FRAME_ANSWER] });
    firstRound(t);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft', '+frame']);
    const [draftCall, frameCall] = t.ai.calls;
    expect(draftCall).not.toHaveProperty('schema');
    expect(frameCall).toMatchObject({ feature: 'capture-build', leaseScope: 'build', operationId: `pm-${t.store.id}`, effort: 'high', maxTokens: 32_000, timeoutMs: 365_000, schema: FRAME_SCHEMA });
    // The photos (same plan as the draft), then the map as a PNG; the cache flags on the last photo and the map.
    expect(labelsOf(frameCall!)).toEqual(['Photo 0', 'Photo 1', 'Photo 2', 'Photo 3', 'The map of the landmarks']);
    expect(imagesOf(frameCall!).map((image) => [image.mediaType, image.cache === true])).toEqual([
      ['image/jpeg', false], ['image/jpeg', false], ['image/jpeg', false], ['image/jpeg', true], ['image/png', true],
    ]);
    // The map really is a PNG (the request names its type; a JPEG label on PNG bytes is refused by the provider).
    const map = Buffer.from((imagesOf(frameCall!).at(-1) as unknown as { data: string }).data, 'base64');
    expect(map.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    const text = textOf(frameCall!);
    expect(text).toContain('Task: write the frame of this product, and only the frame');
    expect(text).toContain('- F4: (1740, 0, 930)');
    expect(text).toContain('top.under.front-right');
    expect(text).not.toContain('<corrections>');

    // BUILD built the drafted table (and wrote nothing); FRAME built the framed one, checked it and wrote the version.
    expect(t.built.map((draft) => (draft.cylinders as { id: string }[]).map((c) => c.id))).toEqual([['leg'], ['front_leg', 'back_leg']]);
    expect(t.checks).toHaveLength(1);
    expect(t.checks[0]).toMatchObject({ framePresent: true, scan: { landmarksUsable: true, feet: 4 } });
    expect(t.checks[0]!.connections!.ends).toHaveLength(4);
    expect(t.checks[0]!.connections!.ends.every((end) => end.touches !== null && end.problem === null)).toBe(true);
    expect(t.store.versions).toHaveLength(1);
    expect(draftOf(t).cylinders.map((c) => c.id)).toEqual(['front_leg', 'back_leg']);
    expect(draftOf(t).boxes).toEqual(TABLE_DRAFT.boxes);
    expect(frameOf(t)).toMatchObject({ applied: true, fixed: false, removed: ['leg'], parts: ['front_leg', 'back_leg'], pieces: 4, feet: 4 });
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
    // The frame answer's question comes first; the draft's own uncertain sentence after it.
    expect(t.store.versions[0]!.questions.map((question) => [question.code, question.text])).toEqual([
      ['MODEL_BAR_PRESENT', 'Bacakların arasında bir alt çıta var mı?'], ['UNCERTAIN', 'Are the legs welded to a frame under the top?'],
    ]);
    expect(hasScoreKey(t.store.versions[0]!.input)).toBe(false);
    expect(t.jobs.jobs).toEqual([{ type: 'photo-model-render', versionId: t.store.versions[0]!.id, tries: 1 }]);
    expect(t.store).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', work: null });
  });

  it('an end in the air: the one frame fix gets the loose end and the first answer; its answer is built (fixed: true)', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_FRAME_LOOSE, TABLE_FRAME_ANSWER] });
    firstRound(t);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft', '+frame', '+frameFix']);
    const fix = t.ai.calls[2]!;
    expect(fix).toMatchObject({ maxTokens: 32_000, schema: FRAME_SCHEMA });
    expect(textOf(fix)).toContain('These ends of bars are not joined as they must be');
    expect(textOf(fix)).toContain('front_leg.to');
    expect(textOf(fix)).toContain('"top.under.front-right + (-197, -60, -131)"');
    expect(frameOf(t)).toMatchObject({ applied: true, fixed: true });
    expect(t.checks[0]!.connections!.ends.every((end) => end.touches !== null)).toBe(true);
  });

  it('a fix that fails keeps the first answer: its loose end is a FRAME_END_LOOSE input, never dropped; a second fix is never sent', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_FRAME_LOOSE, new AiError('AI_REFUSAL')] });
    firstRound(t);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft', '+frame', '+frameFix']);
    expect(frameOf(t)).toMatchObject({ applied: true, fixed: false });
    expect(t.checks[0]!.connections!.ends.filter((end) => end.touches === null)).toMatchObject([{ bar: 'front_leg' }]);
  });

  it('a frame call that fails, an answer that cannot be read, or the product\'s cap: the drafted frame stays and the version says why (never a failed first model)', async () => {
    for (const [script, why, notes] of [
      [[TABLE_DRAFT, new AiError('AI_REFUSAL')], 'CALL_FAILED', ['+draft', '+frame']],
      [[TABLE_DRAFT, 'not an object'], 'ANSWER_UNUSABLE', ['+draft', '+frame']],
      [[TABLE_DRAFT, { topology: 'no bars here' }, { bars: 'none' }], 'NO_BARS', ['+draft', '+frame', '+frameFix']],
    ] as [AiStep[], string, string[]][]) {
      const t = setup({ script });
      firstRound(t);
      expect(await t.tick()).toEqual(['waiting-worker']);
      expect(t.store.notes).toEqual(notes);
      expect(t.store.versions).toHaveLength(1);
      expect(draftOf(t).cylinders.map((c) => c.id)).toEqual(['leg']);
      expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why });
      expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', independent: 'no', detail: { frameLayer: why } });
      expect(t.checks[0]!.connections).toBeNull();
    }

    const capped = setup({ script: [TABLE_DRAFT] });
    firstRound(capped);
    capped.store.spentMicroUsd = 6_000_000n;
    expect(await capped.tick()).toEqual(['waiting-worker']);
    expect(capped.store.notes).toEqual(['+draft']);
    expect(frameOf(capped)).toEqual({ schemaVersion: 1, applied: false, why: 'PRODUCT_CAPPED' });
  });

  it('a framed draft that does not build: the drafted one is built instead (DID_NOT_BUILD)', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_FRAME_ANSWER] });
    firstRound(t);
    // BUILD's build of the drafted table, then FRAME's of the framed one (fails), then the drafted one again.
    t.builder.outputs.push(builtOutput(), unbuiltOutput());
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.built).toHaveLength(3);
    expect(draftOf(t).cylinders.map((c) => c.id)).toEqual(['leg']);
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'DID_NOT_BUILD' });
  });

  it('a paid frame answer is kept on the row before the build: a build thread fault is tried again a minute later without a second call', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_FRAME_ANSWER] });
    firstRound(t);
    t.builder.outputs.push(builtOutput(), new PhotoModelBuildError('FAILED', 'the thread died'));
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store).toMatchObject({ status: 'PENDING', step: 'FRAME', work: { frame: { stage: 'FINAL', fixed: false } } });
    t.store.comeDue();
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.ai.calls).toHaveLength(2);
    expect(frameOf(t)).toMatchObject({ applied: true });
  });

  it('no scan, or a scan whose landmarks are blocked: no frame call; the frame is FRAME_UNMEASURED (part 7 would have said OK for a usable scan without a frame layer)', async () => {
    const none = setup({ script: [TABLE_DRAFT], scan: null });
    expect(await none.tick()).toEqual(['waiting-worker']);
    expect(none.store.notes).toEqual(['+draft']);
    // Review of part 8 (minor 7): it says why (no scan), not "not run".
    expect(frameOf(none)).toEqual({ schemaVersion: 1, applied: false, why: 'NO_SCAN' });
    expect(rowOf(none, 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', detail: { frameLayer: 'NO_SCAN' } });
    const blocked = setup({ script: [TABLE_DRAFT], scan: TABLE_SCAN_BLOCKED });
    expect(await blocked.tick()).toEqual(['waiting-worker']);
    expect(blocked.store.notes).toEqual(['+draft']);
    expect(rowOf(blocked, 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', detail: { frameLayer: 'LANDMARKS_BLOCKED' } });
  });

  it('a draft without a frame never reaches FRAME and its rows are as before', async () => {
    const plain = structuredClone(TABLE_DRAFT) as { cylinders: unknown[] };
    plain.cylinders = [];
    const t = setup({ script: [plain] });
    t.builder.table = tableOfRows(testTable().rows);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft']);
    expect(frameOf(t)).toBeNull();
    expect(t.checks[0]).toMatchObject({ framePresent: false, connections: null });
  });
});

describe('review of part 8: a first round never loses its buildable model to the frame layer, and never pays twice', () => {
  /** A first round already at FRAME with its built draft, as BUILD leaves it; `extra` is more working state on the row. */
  const atFrame = (t: ReturnType<typeof setup>, extra: Record<string, unknown> = {}, tasks: string[] = ['draft']) => {
    Object.assign(t.store, { status: 'PENDING', step: 'FRAME', roundTasks: tasks, work: { photoPlan: { photos: [0, 1, 2, 3], edge: 1280 }, draft: structuredClone(TABLE_DRAFT), ...extra } });
  };

  it('minor 2: an answer kept on the row (ANSWERED) is assembled by the next claim without a call', async () => {
    const t = setup();
    atFrame(t, { frame: { stage: 'ANSWERED', task: 'frame', json: TABLE_FRAME_ANSWER, attempt: null } }, ['draft', 'frame']);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.ai.calls).toHaveLength(0);
    expect(frameOf(t)).toMatchObject({ applied: true, fixed: false });
  });

  it('minor 2: right after the call the answer is on the row before it is assembled', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_FRAME_LOOSE, TABLE_FRAME_ANSWER] });
    const works: unknown[] = [];
    const save = t.store.saveWork.bind(t.store);
    t.store.saveWork = async (run, work, options) => { works.push(structuredClone(work)); return save(run, work, options); };
    await t.tick();
    expect(works.map((work) => (work as { frame?: { stage: string } }).frame?.stage)).toEqual(['ANSWERED', 'ATTEMPT', 'ANSWERED', 'FINAL']);
  });

  it('minor 9: a saved ATTEMPT on a new claim sends the frame fix, not the frame again', async () => {
    const t = setup({ script: [TABLE_FRAME_ANSWER] });
    atFrame(t, { frame: { stage: 'ATTEMPT', json: TABLE_FRAME_LOOSE } }, ['draft', 'frame']);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+frameFix']);
    expect(textOf(t.ai.calls[0]!)).toContain('These ends of bars are not joined as they must be');
    expect(frameOf(t)).toMatchObject({ applied: true, fixed: true });
  });

  it('minor 1: on its last claim of the step a first round builds the drafted frame (RETRIES_USED), sending nothing', async () => {
    const t = setup();
    atFrame(t);
    t.store.attempts = 2;
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.ai.calls).toHaveLength(0);
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'RETRIES_USED' });
    expect(draftOf(t).cylinders.map((c) => c.id)).toEqual(['leg']);
  });

  it('second review, minor 2: on the last claim what is paid is used: FINAL and ANSWERED are built, an ATTEMPT is kept without its fix; never RETRIES_USED', async () => {
    for (const [frame, fixed] of [
      [{ stage: 'FINAL', json: TABLE_FRAME_ANSWER, fixed: false }, false],
      [{ stage: 'ANSWERED', task: 'frame', json: TABLE_FRAME_ANSWER, attempt: null }, false],
      [{ stage: 'ATTEMPT', json: TABLE_FRAME_LOOSE }, false],
    ] as const) {
      const t = setup();
      atFrame(t, { frame }, ['draft', 'frame']);
      t.store.attempts = 2;
      expect(await t.tick(), frame.stage).toEqual(['waiting-worker']);
      expect(t.ai.calls, frame.stage).toHaveLength(0);
      expect(frameOf(t), frame.stage).toMatchObject({ applied: true, fixed });
    }
  });

  it('second review, minor 3: a fault after a paid answer was kept counts against the run as it is now (its claims afresh), so the next claim builds it', async () => {
    const t = setup({ script: [TABLE_FRAME_ANSWER] });
    const base = withBase(t);
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'x', photo: null, render: null, counts: null }] });
    Object.assign(t.store, { step: 'FRAME', attempts: 2, work: { photoPlan: { photos: [0, 1, 2, 3], edge: 1280 } } });
    // The answer is kept (claims afresh); then the build fails outside the build thread's own errors (a fault of ours).
    t.builder.outputs.push(new Error('boom'));
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store).toMatchObject({ status: 'PENDING', step: 'FRAME', work: { frame: { stage: 'FINAL' } } });
    t.store.comeDue();
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.ai.calls).toHaveLength(1);
    expect(frameOf(t)).toMatchObject({ applied: true });
  });

  it('second review, minor 10: when the paid answer cannot be kept (the row write fails twice), the next claim asks again as the task\'s one retry', async () => {
    const t = setup({ script: [TABLE_DRAFT, during(() => { t.store.failWrites = 2; }, TABLE_FRAME_ANSWER), TABLE_FRAME_ANSWER] });
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store).toMatchObject({ status: 'PENDING', step: 'FRAME' });
    t.store.comeDue();
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft', '+frame', '+frame']);
    expect(frameOf(t)).toMatchObject({ applied: true });
  });

  it('second review, minor 11: a ceilings read that keeps failing ends, on the step\'s third claim, with the drafted frame shipped (RETRIES_USED)', async () => {
    const t = setup();
    atFrame(t);
    (t.ai.client as unknown as { captureCeilings: () => Promise<never> }).captureCeilings = async () => { throw new Error('database down'); };
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store.attempts).toBe(1);
    t.store.comeDue();
    expect(await t.tick()).toEqual(['delayed']);
    t.store.comeDue();
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.ai.calls).toHaveLength(0);
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'RETRIES_USED' });
  });

  it('major 1: a U bar on each side stands on all four feet: no fix call, COUNT_DIFFERS OK, the frame measured', async () => {
    const u = { id: 'side_u', from: 'F1', via: [{ at: 'top.under.back-left + (60, 0, 60)', bend: null }, { at: 'top.under.front-left + (60, 0, -60)', bend: null }], to: 'F3', mirror: 'x', radius: null, straight: false, equalLegs: false, meets: null, photos: [0], why: '' };
    const t = setup({ script: [TABLE_DRAFT, { ...TABLE_FRAME_ANSWER, bars: [u] }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft', '+frame']);
    expect(rowOf(t, 'COUNT_DIFFERS')).toMatchObject({ level: 'OK', detail: { counted: [{ source: 'SCAN', scanFeet: 4, built: 4, missed: [] }] } });
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
  });

  it('second review, minor 7: a paid answer replayed by a later claim is held only to the counts of authors whose consent holds now', async () => {
    const t = setup();
    const base = withBase(t);
    // An earlier round of the lineage, by author-2, stated three legs.
    const earlier = t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'Üç ayak', photo: null, render: null, counts: { LEGS: 3 } }], by: 'author-2' });
    const v2 = t.store.addReadyVersion(structuredClone(TABLE_DRAFT), [0, 1, 2, 3].map(sha), { renders: true, roundId: earlier, parentVersionId: base });
    for (const view of PHOTO_MODEL_VIEWS) t.storage.objects.set(t.store.versions.at(-1)!.renders!.find((entry) => entry.view === view)!.key, render);
    Object.assign(t.store, { status: 'READY', step: 'READY', roundId: null });
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: v2, points: [{ text: 'Ayaklar düz', photo: null, render: null, counts: null }], by: 'author-1' });
    // The frame answer (four legs) is on the row; author-2 has withdrawn since.
    Object.assign(t.store, { step: 'FRAME', roundTasks: ['frame'], work: { photoPlan: { photos: [0, 1, 2, 3], edge: 1280 }, frame: { stage: 'ANSWERED', task: 'frame', json: TABLE_FRAME_ANSWER, attempt: null } } });
    t.world.withdrawn = ['author-2'];
    // With author-2's "three legs" the four-legged answer would be sent back (a paid fix); without it, it is kept.
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.ai.calls).toHaveLength(0);
    expect(rowOf(t, 'COUNT_DIFFERS')!.detail.counted).toEqual([expect.objectContaining({ source: 'SCAN' })]);
  });

  it('minor 1: a paid answer starts the step\'s claims again', async () => {
    const t = setup({ script: [TABLE_FRAME_LOOSE, AiErrorOf('AI_TIMEOUT')] });
    atFrame(t);
    t.store.attempts = 1;
    // The frame answer (kept, claims reset), then the fix times out: released, the claim counted from zero.
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store).toMatchObject({ step: 'FRAME', attempts: 0, work: { frame: { stage: 'ATTEMPT' } } });
  });

  it('minor 3: a budget at the frame call does not hold the first model: the drafted frame ships flagged (BUDGET); a FRAME round waits as before', async () => {
    const t = setup({ script: [during(() => { t.ai.ceilings.vendor = true; }, TABLE_DRAFT)] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft']);
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'BUDGET' });
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', detail: { frameLayer: 'BUDGET' } });

    const round = setup();
    const base = withBase(round);
    round.ai.ceilings.vendor = true;
    round.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'x', photo: null, render: null, counts: null }] });
    expect(await round.tick()).toEqual(['waiting-budget']);
  });

  it('minor 4: a frame request refused for configuration keeps the claims pause and the paid draft (CALL_FAILED)', async () => {
    const t = setup({ script: [TABLE_DRAFT, AiErrorOf('AI_REQUEST_INVALID')] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'CALL_FAILED' });
    expect(t.pause.claimsPausedUntil).toBeGreaterThan(Date.now());
    expect(t.store.notes).toEqual(['+draft', '+frame', '-frame']);
  });

  it('minor 9: the frame call\'s retry goes through the store\'s cap check; at the cap the drafted frame stays (PRODUCT_CAPPED)', async () => {
    const t = setup({ script: [TABLE_DRAFT, AiErrorOf('AI_TIMEOUT')] });
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store.notes).toEqual(['+draft', '+frame']);
    t.store.spentMicroUsd = 6_000_000n;
    t.store.comeDue();
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft', '+frame']);
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'PRODUCT_CAPPED' });
  });

  it('M2: a first round whose measured frame has fewer straight pieces than the drafted one: a PARTS_REMOVED FLAG the vendor may correct', async () => {
    const rail = { id: 'rail', role: 'frame', section: 'round', from: { x: 60, y: 300, z: 60 }, to: { x: 60, y: 300, z: 930 }, radiusFrom: 10, radiusTo: 10, material: 'steel', mirror: 'x', repeat: { count: 1, step: { x: 0, y: 0, z: 0 } } };
    const railed = { ...structuredClone(TABLE_DRAFT), cylinders: [...(TABLE_DRAFT.cylinders as unknown[]), rail] };
    const t = setup({ script: [railed, TABLE_FRAME_ANSWER] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(frameOf(t)).toMatchObject({ applied: true, straightPieces: 4, drafted: { pieces: 6 } });
    expect(rowOf(t, 'PARTS_REMOVED')).toMatchObject({ level: 'FLAG', detail: { frameBars: { before: 6, after: 4, drafted: true } } });
    expect(rowOf(t, 'COUNT_DIFFERS')).toMatchObject({ level: 'OK' });
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
    expect(vendorChecksOf(rowsOf(t)).find((row) => row.code === 'PARTS_REMOVED')).toMatchObject({ level: 'FLAG', action: 'CORRECT', sources: ['FRAME_BARS_DRAFTED'] });
  });

  it('major 1 (second review): scan feet nothing stands on: the fix is told those feet by name, then COUNT_DIFFERS FLAG and the frame not counted as measured', async () => {
    const t = setup({ script: [TABLE_DRAFT, TABLE_FRAME_TWO_LEGS, TABLE_FRAME_TWO_LEGS] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft', '+frame', '+frameFix']);
    expect(textOf(t.ai.calls[2]!)).toContain('nothing of the frame stands on foot F3 at (60, 0, 930)');
    expect(textOf(t.ai.calls[2]!)).not.toContain('foot F1 ');
    expect(rowOf(t, 'COUNT_DIFFERS')).toMatchObject({ level: 'FLAG', detail: { counted: [{ source: 'SCAN', scanFeet: 4, built: 2, missed: ['F3', 'F4'] }] } });
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', detail: { frameLayer: 'FEET_UNMATCHED' } });
    const vendor = vendorChecksOf(rowsOf(t));
    // The vendor's action for this FLAG is the projection's (`CORRECTABLE_FLAGS`, not this part's file): NONE until COUNT_DIFFERS is added there.
    expect(vendor.find((row) => row.code === 'COUNT_DIFFERS')).toMatchObject({ level: 'FLAG', sources: ['SCAN'] });
    expect(vendor.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', reason: 'FEET_UNMATCHED' });
    expect(vendor.find((row) => row.code === 'PARTS_REMOVED')).toMatchObject({ level: 'FLAG', sources: ['FRAME_BARS_DRAFTED'] });
  });
});

describe('review of the db check: what the vendor reads is made from what the runner writes', () => {
  /** The vendor's view of the run's newest version, read back through the store the way the service reads it. */
  const vendorView = async (t: ReturnType<typeof setup>) => {
    const [newest] = await t.store.asStore.versionsOfRunUnscoped(t.store.id);
    return vendorVersionOf(t.store.ids.productId, newest!, true, 0);
  };

  it('a FRAME correction run as PARTS reads ranAs PARTS, with a check table that has no FRAME_UNMEASURED row of its own (the stand-in builder\'s)', async () => {
    const moved = structuredClone(TABLE_DRAFT) as { cylinders: Record<string, unknown>[] };
    moved.cylinders[0]!.to = { x: 220, y: 720, z: 180 };
    const t = setup({ script: [{ plan: [], revised: moved, questions: [] }], scan: null });
    t.builder.table = tableOfRows(testTable().rows);
    const base = withBase(t);
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'Ayaklar daha içeride', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    const view = await vendorView(t);
    expect(view).toMatchObject({ layer: 'FRAME', ranAs: 'PARTS' });
    expect(view.checks.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', reason: 'NO_SCAN' });
  });

  it('a FRAME correction the frame layer took reads ranAs FRAME', async () => {
    const t = setup({ script: [TABLE_FRAME_ANSWER] });
    t.builder.table = tableOfRows(testTable().rows);
    const base = withBase(t);
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'x', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    const view = await vendorView(t);
    expect(view).toMatchObject({ layer: 'FRAME', ranAs: 'FRAME' });
    // Measured: no unmeasured row is added.
    expect(view.checks.some((row) => row.code === 'FRAME_UNMEASURED')).toBe(false);
  });

  it('a first round shipped with its drafted frame (BUDGET) shows the unmeasured frame with its reason, whatever rows the check table had', async () => {
    const t = setup({ script: [during(() => { t.ai.ceilings.vendor = true; }, TABLE_DRAFT)] });
    t.builder.table = tableOfRows(testTable().rows);
    expect(await t.tick()).toEqual(['waiting-worker']);
    const view = await vendorView(t);
    expect(view).not.toHaveProperty('ranAs');
    expect(view.checks.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', layer: 'frame', reason: 'BUDGET', action: 'NONE' });
    expect(view.uncheckedLayers).toContain('frame');
  });
});

describe('part 8: the real build and check threads on the framed table', () => {
  it('the drafted table builds, the framed one builds, and its check table has the ends of the bars (FRAME_END_LOOSE OK) and a measured frame', async () => {
    const store = new MemoryRunStore({ productId: randomUUID(), vendorId: VENDOR, evidenceId: randomUUID(), scanAssetId: null });
    store.scanMeasure = TABLE_SCAN_ROW;
    const world: FakeWorld = {
      product: { id: store.ids.productId, vendorId: VENDOR, name: 'Masa', category: 'Masa', ...TABLE_SIZE, object: true, vendorApproved: true },
      allowed: true, consent: true, setId: store.ids.evidenceId, slots: ['FRONT', 'DIAGONAL_LEFT', 'SIDE'], frames: photos.slice(0, 3), framesGone: false,
    };
    const ai = fakeAi([TABLE_DRAFT, TABLE_FRAME_ANSWER]);
    const { runner } = runnerWith({ store: store.asStore, ai, jobs: fakeJobs(), storage: fakeStorage(), builder: new ThreadedPhotoModelBuilder(), world });
    expect((await runner.runOnce()).outcomes).toEqual(['waiting-worker']);
    expect(store.notes).toEqual(['+draft', '+frame']);
    const version = store.versions.at(-1)!;
    expect(version.input.frame).toMatchObject({ applied: true, pieces: 4 });
    const rows = version.input.checks as CheckRow[];
    expect(rows.find((row) => row.code === 'FRAME_END_LOOSE')).toMatchObject({ level: 'OK', detail: { ends: 4, count: 0 } });
    expect(rows.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
    expect(rows.find((row) => row.code === 'SIZE_MISMATCH')).toMatchObject({ level: 'OK' });
    // What the structure checks say of legs that end under the top, as built (recorded here for the database check's expectations).
    expect(rows.filter((row) => row.level === 'FAIL').map((row) => row.code)).toEqual([]);
  }, 60_000);
});

describe('part 8: a FRAME correction', () => {
  it('runs as the frame layer: PREPARE -> FRAME, the call with the fenced points, the map and the point\'s image; LEGS counted (sent back once, then a FAIL), the rest unchecked; nothing outside the frame changed', async () => {
    const t = setup({ script: [TABLE_FRAME_ANSWER, TABLE_FRAME_ANSWER] });
    const base = withBase(t);
    t.store.queue({
      origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base,
      points: [
        { text: 'Üç ayak var', photo: { index: 1, rect }, render: { versionId: base, view: 'front_left', rect }, counts: { LEGS: 3 } },
        { text: 'Alt çıta yok', photo: null, render: null, counts: { BARS_AT_MARK: 2 } },
      ],
    });
    const outcome = await t.tick();
    expect([outcome, t.store.failureCode]).toEqual([['waiting-worker'], null]);
    // Four legs built, three stated: the frame is sent back once with the count, then the count is a FAIL row.
    expect(t.store.notes).toEqual(['+frame', '+frameFix']);
    expect(textOf(t.ai.calls[1]!)).toContain('the stated count of legs is exactly 3');
    const [call] = t.ai.calls;
    expect(call).toMatchObject({ maxTokens: 32_000, schema: FRAME_SCHEMA });
    expect(labelsOf(call!)).toEqual(['Photo 0', 'Photo 1', 'Photo 2', 'Photo 3', 'The map of the landmarks', 'Correction 1']);
    const text = textOf(call!);
    expect(text).toContain('<corrections>\n1. Üç ayak var [marked: photo 1; model view front left; image "Correction 1"]\n2. Alt çıta yok\n</corrections>');
    expect(text).toContain('- exactly 3 pieces of the frame reach the floor');
    expect(text).toContain('that the program does not count');

    const version = t.store.versions.at(-1)!;
    expect(version).toMatchObject({ parentVersionId: base, origin: 'CORRECTION', status: 'RENDERING' });
    expect(frameOf(t)).toMatchObject({ applied: true, pieces: 4 });
    // The frame's own parts may go and come; nothing else changed.
    expect(rowOf(t, 'PARTS_REMOVED')).toMatchObject({ level: 'OK' });
    expect(rowOf(t, 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'OK', detail: { roundLayer: 'FRAME' } });
    expect(rowOf(t, 'COUNT_DIFFERS')).toMatchObject({ level: 'FAIL', detail: { count: 1, counted: [{ key: 'LEGS', source: 'SCAN', scanFeet: 4, built: 4 }, { key: 'LEGS', source: 'VENDOR', stated: 3, built: 4 }] } });
    expect(rowOf(t, 'COUNTS_UNCHECKED')).toMatchObject({ level: 'NOT_CHECKED', detail: { keys: ['BARS_AT_MARK'] } });
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
    // The base's uncertain sentence was asked already; the version asks the frame's question.
    expect(version.questions.map((question) => question.code)).toEqual(['MODEL_BAR_PRESENT']);
    expect(t.store.renderResult('READY')).toBe(true);
    expect(await t.tick()).toEqual(['ready']);
  });

  it('a frame with fewer bar pieces than the base\'s measured frame is a PARTS_REMOVED FAIL (OC-01: three rails dropped silently)', async () => {
    // Two legs on a scan of four feet are sent back once (review M2); the fix answers the same.
    const t = setup({ script: [TABLE_FRAME_ANSWER, TABLE_FRAME_TWO_LEGS, TABLE_FRAME_TWO_LEGS] });
    const base = withBase(t);
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'Ayaklar düz', photo: null, render: null, counts: null }] });
    await t.tick();
    t.store.renderResult('READY');
    expect(await t.tick()).toEqual(['ready']);
    const second = t.store.versions.at(-1)!.id;
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: second, points: [{ text: 'Arka ayaklar eğik', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(rowOf(t, 'PARTS_REMOVED')).toMatchObject({ level: 'FAIL', detail: { frameBars: { before: 4, after: 2 } } });
    // The second call carried the first round's sentence.
    expect(textOf(t.ai.calls[1]!)).toContain('<earlier>\n1. Ayaklar düz\n</earlier>');
  });

  it('a frame call that fails fails the round: READY again, the round counted, the base stands', async () => {
    const t = setup({ script: [new AiError('AI_REFUSAL')] });
    const base = withBase(t);
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'x', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['failed']);
    expect(t.store).toMatchObject({ status: 'READY', failureCode: 'AI_REFUSAL', roundsUsed: 1 });
    expect(t.store.versions).toHaveLength(1);
  });

  it('a framed draft that does not build fails the round as DRAFT_UNUSABLE (there is no drafted frame to fall back to)', async () => {
    const t = setup({ script: [TABLE_FRAME_ANSWER] });
    const base = withBase(t);
    t.builder.outputs.push(unbuiltOutput());
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'x', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['failed']);
    expect(t.store).toMatchObject({ status: 'READY', failureCode: 'DRAFT_UNUSABLE' });
  });

  it('without a scan it runs as PARTS (D6): the revise task, and the version says the frame guarantee did not apply; only frame parts may change', async () => {
    const moved = structuredClone(TABLE_DRAFT) as { cylinders: Record<string, unknown>[]; boxes: Record<string, unknown>[] };
    moved.cylinders[0]!.to = { x: 220, y: 720, z: 180 };
    const t = setup({ script: [{ plan: [], revised: moved, questions: [] }], scan: null });
    const base = withBase(t);
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'Ayaklar daha içeride', photo: null, render: null, counts: { LEGS: 4 } }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+revise']);
    expect(t.ai.calls[0]).not.toHaveProperty('schema');
    expect(textOf(t.ai.calls[0]!)).toContain('These corrections are about the parts');
    expect(frameOf(t)).toEqual({ schemaVersion: 1, applied: false, why: 'NO_SCAN', ranAs: 'PARTS' });
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', detail: { frameLayer: 'NO_SCAN', ranAs: 'PARTS' } });
    expect(rowOf(t, 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'OK' });
    expect(rowOf(t, 'COUNTS_UNCHECKED')).toMatchObject({ detail: { keys: ['LEGS'] } });
    expect(rowsOf(t).some((row) => row.code === 'COUNT_DIFFERS')).toBe(false);

    // The same round moving the top too: outside the frame, a FAIL.
    const both = structuredClone(moved);
    both.boxes[0]!.min = { x: 0, y: 700, z: 0 };
    const t2 = setup({ script: [{ plan: [], revised: both, questions: [] }], scan: null });
    const base2 = withBase(t2);
    t2.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base2, points: [{ text: 'x', photo: null, render: null, counts: null }] });
    await t2.tick();
    expect(rowOf(t2, 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'FAIL', detail: { parts: ['top'] } });
  });

  it('review M1: run as PARTS, a revise answer that leaves out a frame rail is a PARTS_REMOVED FAIL (frame parts may change, never vanish silently)', async () => {
    const rail = { id: 'rail', role: 'frame', section: 'round', from: { x: 60, y: 300, z: 60 }, to: { x: 60, y: 300, z: 930 }, radiusFrom: 10, radiusTo: 10, material: 'steel', mirror: 'x', repeat: { count: 1, step: { x: 0, y: 0, z: 0 } } };
    const railed = { ...structuredClone(TABLE_DRAFT), cylinders: [...(TABLE_DRAFT.cylinders as unknown[]), rail] };
    const without = structuredClone(TABLE_DRAFT) as { cylinders: Record<string, unknown>[] };
    without.cylinders[0]!.to = { x: 220, y: 720, z: 180 };
    const t = setup({ script: [{ plan: [], revised: without, questions: [] }], scan: null });
    const base = withBase(t, railed);
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'Ayaklar daha içeride', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+revise']);
    expect(rowOf(t, 'PARTS_REMOVED')).toMatchObject({ level: 'FAIL', detail: { parts: ['rail'] } });
    // The moved leg is the round's own layer: no change outside it.
    expect(rowOf(t, 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'OK' });
  });

  it('a later PARTS round that leaves a measured frame as it was keeps it measured, its ends checked again; one that changes it does not', async () => {
    const t = setup({ script: [TABLE_FRAME_ANSWER] });
    const base = withBase(t);
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'x', photo: null, render: null, counts: null }] });
    await t.tick();
    t.store.renderResult('READY');
    await t.tick();
    const framed = t.store.versions.at(-1)!;
    const same = structuredClone(framed.input.draft) as Record<string, unknown>;
    t.ai.script.push({ plan: [], revised: same, questions: [] });
    t.store.queue({ origin: 'CORRECTION', layer: 'SURFACE', baseVersionId: framed.id, points: [{ text: 'Tabla daha koyu', photo: null, render: null, counts: { LEGS: 4 } }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(frameOf(t)).toMatchObject({ applied: true, inherited: true });
    expect(t.checks.at(-1)!.connections!.ends).toHaveLength(4);
    expect(rowOf(t, 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
    expect(rowOf(t, 'COUNT_DIFFERS')).toMatchObject({ level: 'OK' });
  });

  it('review of part 9, B1 for the frame call: an own author who withdrew ends the round unsent, and it is given back', async () => {
    const t = setup({ script: [] });
    const base = withBase(t);
    t.world.withdrawn = ['author-1'];
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: base, points: [{ text: 'x', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['failed']);
    expect(t.store).toMatchObject({ status: 'READY', failureCode: 'CONSENT_WITHDRAWN', roundsUsed: 0 });
    expect(t.ai.calls).toHaveLength(0);
  });
});

