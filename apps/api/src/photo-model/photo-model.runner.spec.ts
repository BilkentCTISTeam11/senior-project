import { randomUUID } from 'node:crypto';
import { PhotoModelBuildError } from '@keyif/photo-model';
import { beforeAll, describe, expect, it } from 'vitest';
import { AiError } from '../ai/ai.errors';
import { MemoryRunStore } from './__fixtures__/memory-run-store';
import {
  builtOutput, during, EXAMPLE_DRAFT, EXAMPLE_SIZE, fakeAi, fakeBuilder, fakeJobs, fakeStorage, HANG, runnerWith, testPhoto, testTable, unbuiltOutput,
  type AiStep, type FakeWorld,
} from './__fixtures__/runner-fakes';
import { ThreadedPhotoModelBuilder, type PhotoModelBuilder } from './photo-model-builder';
import { hasScoreKey } from './run-state';

/**
 * OC-10a part 7: the runner's steps on a run held in memory (`MemoryRunStore` follows the real store's guards), with a
 * scripted client, a recording queue and storage, and a builder without threads except where the test is about the
 * threads. The same cases run against the real store in `test/photo-model-runner.db-check.ts`.
 */
let photos: Buffer[];
beforeAll(async () => {
  photos = [await testPhoto('#e9e4da'), await testPhoto('#b0a090'), await testPhoto('#404040')];
});

const VENDOR = randomUUID();
function setup(options: { script?: AiStep[]; scan?: boolean; builder?: PhotoModelBuilder; frames?: Buffer[]; slots?: string[] } = {}) {
  const store = new MemoryRunStore({ productId: randomUUID(), vendorId: VENDOR, evidenceId: randomUUID(), scanAssetId: options.scan ? randomUUID() : null });
  const frames = options.frames ?? photos;
  const world: FakeWorld = {
    product: { id: store.ids.productId, vendorId: VENDOR, name: 'Gardırop', category: 'Dolap', ...EXAMPLE_SIZE, object: true, vendorApproved: true },
    allowed: true, consent: true, setId: store.ids.evidenceId, slots: options.slots ?? ['FRONT', 'DIAGONAL_LEFT', 'SIDE', ...frames.slice(3).map(() => 'CLOSEUP')],
    frames, framesGone: false,
  };
  const ai = fakeAi(options.script ?? [EXAMPLE_DRAFT]);
  const jobs = fakeJobs();
  const storage = fakeStorage();
  const builder = options.builder ?? fakeBuilder();
  const { runner, pause } = runnerWith({ store: store.asStore, ai, jobs, storage, builder, world });
  const tick = async () => (await runner.runOnce()).outcomes;
  return { store, world, ai, jobs, storage, builder: builder as ReturnType<typeof fakeBuilder>, runner, pause, tick };
}
const MEASURE = {
  schemaVersion: 1, scanAssetId: 'a', sourceFormat: 'GLB', inputSha256: 'x',
  measure: {
    size: { verdict: 'MATCH', scan: { long: 1500, short: 600, height: 2100 }, declared: { long: 1500, short: 600, height: 2100 }, worst: 1, worstDimension: 'long', thresholds: { record: 1.15, ask: 1.35 } },
    landmarksUsable: true, landmarksBlockedBy: [], feet: [{ id: 'F1' }, { id: 'F2' }, { id: 'F3' }, { id: 'F4' }],
  },
};

describe('OC-17: the engine guard', () => {
  // Part A2: a DETAILED run has steps of its own (`photo-model.runner.detailed.spec.ts`); a FAST step is none of them.
  it.each(['DRAFT', 'BUILD', 'REVISE', 'FRAME'] as const)('a DETAILED run found at %s is never walked through the FAST steps: its round fails ROUND_NOT_SUPPORTED, with no call, no job and no file read', async (step) => {
    const t = setup();
    t.store.engine = 'DETAILED';
    t.store.step = step;
    expect(await t.tick()).toEqual(['failed']);
    expect(t.store).toMatchObject({ status: 'FAILED', failureCode: 'ROUND_NOT_SUPPORTED', versions: [], roundTasks: [] });
    expect(t.ai.calls).toEqual([]);
    expect(t.jobs.jobs).toEqual([]);
    expect(t.storage.builds.size).toBe(0);
    expect(t.builder.builds).toBe(0);
  });
});

describe('a whole first round', () => {
  it('PREPARE, DRAFT and BUILD in one claim with the real build and check threads; then RENDER and READY', async () => {
    const t = setup({ builder: new ThreadedPhotoModelBuilder() });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', work: null, worker: { tries: 1 } });
    const [version] = t.store.versions;
    // The API's one file: build.glb of version 1, a real GLB out of the build thread.
    const glb = t.storage.builds.get(`${t.store.id}/1`)!;
    expect(Buffer.from(glb.buffer, glb.byteOffset, 4).toString('latin1')).toBe('glTF');
    expect(t.jobs.jobs).toEqual([{ type: 'photo-model-render', versionId: version!.id, tries: 1 }]);
    // The check table is stored with the version; the file is not validated yet; the photos it was built from are recorded.
    const rows = version!.input.checks as { code: string; level: string }[];
    expect(rows.map((row) => row.code)).toEqual(expect.arrayContaining(['SIZE_UNCHECKED', 'PARTS_INTERSECT', 'PART_FLOATS', 'DETAIL_UNCHECKED', 'GLB_VALIDATION']));
    expect(rows.find((row) => row.code === 'GLB_VALIDATION')).toMatchObject({ level: 'NOT_CHECKED' });
    expect(version!.input.frameShas).toHaveLength(3);
    expect(version!.input.buildReport).toMatchObject({ ok: true, photoPlan: { photos: [0, 1, 2], edge: 1280 } });
    // The model's own `uncertain` sentence is a free-text question of the version.
    expect(version!.questions).toEqual([expect.objectContaining({ source: 'MODEL', code: 'UNCERTAIN', kind: 'TEXT', text: 'Is the right door hinged on the right side?' })]);
    expect(hasScoreKey(version!.input)).toBe(false);

    // Nothing is claimed while the render is out.
    expect(await t.tick()).toEqual([]);
    expect(t.store.renderResult('READY')).toBe(true);
    expect(await t.tick()).toEqual(['ready']);
    expect(t.store).toMatchObject({ status: 'READY', step: 'READY', roundId: null, failureCode: null });
    expect(t.ai.calls).toHaveLength(1);
  }, 60_000);

  it('the one call: capture-build under the build lease, the run\'s operation id, the draft\'s limits, the vendor and no user, photos by their set number', async () => {
    const t = setup();
    await t.tick();
    const [call] = t.ai.calls;
    expect(call).toMatchObject({
      feature: 'capture-build', leaseScope: 'build', operationId: `pm-${t.store.id}`, vendorId: VENDOR, effort: 'high', maxTokens: 14_000, timeoutMs: 173_000,
    });
    expect(call).not.toHaveProperty('userId');
    expect(call).not.toHaveProperty('schema');
    expect(call!.signal).toBeInstanceOf(AbortSignal);
    const content = call!.messages[0]!.content;
    expect(content.filter((block) => block.type === 'text').map((block) => (block as { text: string }).text.slice(0, 7))).toEqual(['Photo 0', 'Photo 1', 'Photo 2', 'Task: w']);
    const images = content.filter((block) => block.type === 'image') as { cache?: true }[];
    expect(images.map((image) => image.cache === true)).toEqual([false, false, true]);
    expect((content.at(-1) as { text: string }).text).toContain('Gardırop (Dolap)');
    expect(t.store.notes).toEqual(['+draft']);
  });

  it('review M9: a full set of 12 photos is 12 images, never more than the client\'s 20', async () => {
    const twelve = await Promise.all(Array.from({ length: 12 }, (_unused, index) => testPhoto(`#${(index + 1).toString(16).repeat(6)}`)));
    const t = setup({ frames: twelve });
    await t.tick();
    const images = t.ai.calls[0]!.messages.flatMap((message) => message.content).filter((block) => block.type === 'image');
    expect(images).toHaveLength(12);
    expect(images.length).toBeLessThanOrEqual(20);
  });

  it('plan rule 32(f): a run that names a scan never measures it: no scan job, PREPARE -> DRAFT, and the checks get no scan', async () => {
    const t = setup({ scan: true });
    let checked: unknown = 'not called';
    t.builder.check = async (input) => { checked = input.scan; return testTable(); };
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.step).toBe('RENDER');
    expect(t.jobs.jobs.map((job) => job.type)).toEqual(['photo-model-render']);
    expect(checked).toBeNull();
  });

  it('plan rule 32(f): a run stored at SCAN_MEASURE with a measure goes on to DRAFT; neither the measure nor a size mismatch is read', async () => {
    const t = setup({ scan: true });
    t.store.status = 'WAITING_WORKER';
    t.store.step = 'SCAN_MEASURE';
    t.store.work = { photoPlan: { photos: [0, 1, 2], edge: 1280 } };
    t.store.scanMeasure = { ...MEASURE, measure: { ...MEASURE.measure, size: { ...MEASURE.measure.size, verdict: 'MISMATCH' } } };
    t.store.worker = { tries: 1, done: true, failureCode: null, deadlinePassed: false };
    let checked: unknown = 'not called';
    t.builder.check = async (input) => { checked = input.scan; return testTable(); };
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.step).toBe('RENDER');
    expect(t.store.sizeQuestion).toBeNull();
    expect(t.jobs.jobs.map((job) => job.type)).toEqual(['photo-model-render']);
    expect(checked).toBeNull();
  });
});

describe('an unusable draft', () => {
  it('an answer that is no JSON object is repaired once; the review\'s score never reaches the version', async () => {
    const t = setup({ script: ['I cannot do that', { score: 0, verdict: 'revise', issues: [], revised: EXAMPLE_DRAFT }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft', '+repair']);
    expect(t.ai.calls.map((call) => call.maxTokens)).toEqual([14_000, 14_000]);
    expect((t.ai.calls[1]!.messages[0]!.content.at(-1) as { text: string }).text).toContain('could not be built');
    expect(t.store.versions[0]!.input.draft).toEqual(EXAMPLE_DRAFT);
    expect(hasScoreKey(t.store.versions[0]!.input)).toBe(false);
  });

  it('a JSON object that is no blueprint is repaired with what the reader said; a draft that fails twice fails the round, after two calls', async () => {
    const t = setup({ script: [{ boxes: 'none' }, { revised: { still: 'wrong' } }] });
    expect(await t.tick()).toEqual(['failed']);
    expect(t.store).toMatchObject({ status: 'FAILED', failureCode: 'DRAFT_UNUSABLE' });
    expect(t.ai.calls).toHaveLength(2);
    expect((t.ai.calls[1]!.messages[0]!.content.at(-1) as { text: string }).text).toContain('{"boxes":"none"}');
    expect(t.store.versions).toHaveLength(0);
    expect(t.storage.builds.size).toBe(0);
    // Nothing more is ever sent for this round.
    expect(await t.tick()).toEqual([]);
  });

  it('a repair answer the client refuses fails the round too (DRAFT_UNUSABLE), and a draft with a score key is not a draft', async () => {
    const t = setup({ script: [{ ...EXAMPLE_DRAFT, score: 90 }, 'still no object'] });
    expect(await t.tick()).toEqual(['failed']);
    expect(t.store.failureCode).toBe('DRAFT_UNUSABLE');
    expect(t.store.notes).toEqual(['+draft', '+repair']);
  });

  it('a draft that reads but does not build goes BUILD -> FIX (the one repair) -> BUILD; a second failure ends the round', async () => {
    const t = setup({ script: [EXAMPLE_DRAFT, { revised: EXAMPLE_DRAFT }] });
    t.builder.outputs.push(unbuiltOutput());
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft', '+repair']);
    expect(t.builder.builds).toBe(2);
    expect((t.ai.calls[1]!.messages[0]!.content.at(-1) as { text: string }).text).toContain('nothing was built');
    expect(t.store.versions).toHaveLength(1);

    const twice = setup({ script: [EXAMPLE_DRAFT, { revised: EXAMPLE_DRAFT }] });
    twice.builder.outputs.push(unbuiltOutput(), unbuiltOutput());
    expect(await twice.tick()).toEqual(['failed']);
    expect(twice.store).toMatchObject({ status: 'FAILED', failureCode: 'DRAFT_UNUSABLE' });
    expect(twice.ai.calls).toHaveLength(2);
  });
});

describe('faults of a call (D11)', () => {
  it('AI_BUSY twice, then an answer: the start is given back each time and no attempt is counted', async () => {
    const t = setup({ script: [new AiError('AI_BUSY'), new AiError('AI_RATE_LIMITED', 90), EXAMPLE_DRAFT] });
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store).toMatchObject({ status: 'PENDING', step: 'DRAFT', failureCode: 'AI_BUSY', attempts: 0, roundTasks: [] });
    expect(await t.tick()).toEqual([]);
    t.store.comeDue();
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store).toMatchObject({ failureCode: 'AI_RATE_LIMITED', attempts: 0, roundTasks: [] });
    t.store.comeDue();
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft', '-draft', '+draft', '-draft', '+draft']);
  });

  it('a timeout is sent once more (counted, booked); a second one fails the round', async () => {
    const t = setup({ script: [new AiError('AI_TIMEOUT'), new AiError('AI_UNAVAILABLE')] });
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store).toMatchObject({ status: 'PENDING', failureCode: 'AI_TIMEOUT', roundTasks: ['draft'] });
    t.store.comeDue();
    expect(await t.tick()).toEqual(['failed']);
    expect(t.store).toMatchObject({ status: 'FAILED', failureCode: 'AI_UNAVAILABLE' });
    expect(t.store.notes).toEqual(['+draft', '+draft']);
  });

  it('the retry is not sent when the product\'s booked spend has reached its cap', async () => {
    const t = setup({ script: [new AiError('AI_TIMEOUT')] });
    await t.tick();
    t.store.spentMicroUsd = 6_000_000n;
    t.store.comeDue();
    expect(await t.tick()).toEqual(['failed']);
    expect(t.store.failureCode).toBe('PRODUCT_CAPPED');
    expect(t.ai.calls).toHaveLength(1);
  });

  it('a refusal fails the round; a configuration fault fails it and pauses claims and starts', async () => {
    const refused = setup({ script: [new AiError('AI_REFUSAL')] });
    expect(await refused.tick()).toEqual(['failed']);
    expect(refused.store.failureCode).toBe('AI_REFUSAL');
    expect(refused.pause.claimsPausedUntil).toBe(0);

    const config = setup({ script: [new AiError('AI_PROVIDER_AUTH')] });
    expect(await config.tick()).toEqual(['failed']);
    expect(config.store.notes).toEqual(['+draft', '-draft']);
    expect(config.pause.claimsPausedUntil).toBeGreaterThan(Date.now());
    expect(config.pause.startsPausedUntil).toBeGreaterThan(Date.now());
  });
});

describe('budget (D11, B5.6)', () => {
  it('the look-ahead: the vendor\'s own ceiling waits for the next month, any other for the recheck; nothing is sent, nothing noted', async () => {
    const t = setup();
    t.ai.ceilings.vendor = true;
    expect(await t.tick()).toEqual(['waiting-budget']);
    expect(t.store).toMatchObject({ status: 'WAITING_BUDGET', step: 'DRAFT', failureCode: 'VENDOR_BUDGET', attempts: 0 });
    expect(t.ai.calls).toHaveLength(0);
    expect(t.store.notes).toEqual([]);
    // Not due yet: nothing happens. Then the month turns, and the build ceiling is crossed instead.
    expect(await t.tick()).toEqual([]);
    t.ai.ceilings = { app: false, capture: false, vendor: true, build: true };
    t.store.comeDue();
    expect(await t.tick()).toEqual(['waiting-budget']);
    expect(t.store.failureCode).toBe('AI_BUDGET_EXCEEDED');
    // The budget is there again: the run goes on from the step it waited at.
    t.ai.ceilings = { app: false, capture: false, vendor: false, build: false };
    t.store.comeDue();
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+draft']);
  });

  it('a call the client refuses for budget gives its start back and waits', async () => {
    const t = setup({ script: [new AiError('AI_BUDGET_EXCEEDED'), EXAMPLE_DRAFT] });
    expect(await t.tick()).toEqual(['waiting-budget']);
    expect(t.store).toMatchObject({ status: 'WAITING_BUDGET', failureCode: 'AI_BUDGET_EXCEEDED', roundTasks: [] });
    t.store.comeDue();
    expect(await t.tick()).toEqual(['waiting-worker']);
  });
});

describe('every claim asks whether the run may still go on', () => {
  it('the set expiring mid-run: at the next claim the run is cancelled and its files become due', async () => {
    const t = setup();
    await t.tick();
    t.world.setId = null;
    t.store.renderResult('READY');
    expect(await t.tick()).toEqual(['cancelled']);
    expect(t.store).toMatchObject({ status: 'CANCELLED', failureCode: 'EVIDENCE_GONE' });
    expect(t.store.versions[0]!.status).toBe('READY');
  });

  it('a replaced set, a withdrawn consent, a deleted product: cancelled with the reason, before anything is read or spent', async () => {
    for (const [change, code] of [
      [(world: FakeWorld) => { world.setId = randomUUID(); }, 'SET_REPLACED'],
      [(world: FakeWorld) => { world.consent = false; }, 'CONSENT_WITHDRAWN'],
      [(world: FakeWorld) => { world.product = null; }, 'PRODUCT_GONE'],
    ] as const) {
      const t = setup();
      change(t.world);
      expect(await t.tick()).toEqual(['cancelled']);
      expect(t.store).toMatchObject({ status: 'CANCELLED', failureCode: code });
      expect(t.ai.calls).toHaveLength(0);
    }
  });

  it('the set gone while its photos are read: cancelled, not retried', async () => {
    const t = setup();
    t.world.framesGone = true;
    expect(await t.tick()).toEqual(['cancelled']);
    expect(t.store.failureCode).toBe('EVIDENCE_GONE');
  });

  it('the set ending during the draft call: nothing is written, the run is cancelled', async () => {
    const t = setup();
    t.ai.script = [during(() => { t.world.setId = null; }, EXAMPLE_DRAFT)];
    expect(await t.tick()).toEqual(['cancelled']);
    expect(t.storage.builds.size).toBe(0);
    expect(t.store.versions).toHaveLength(0);
  });

  it('a vendor that is not approved or not on the list any more: the run is held, the attempt not counted', async () => {
    const t = setup();
    t.world.allowed = false;
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store).toMatchObject({ status: 'PENDING', failureCode: 'VENDOR_NOT_ALLOWED', attempts: 0 });
    t.world.allowed = true;
    t.world.product = { ...t.world.product!, vendorApproved: false };
    t.store.comeDue();
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store.failureCode).toBe('VENDOR_NOT_APPROVED');
    expect(t.ai.calls).toHaveLength(0);
  });

  it('a set without a required view, or a product without a size, fails at PREPARE', async () => {
    const slots = setup({ slots: ['FRONT', 'BACK', 'CLOSEUP'] });
    expect(await slots.tick()).toEqual(['failed']);
    expect(slots.store.failureCode).toBe('NOT_READY_TO_BUILD');
    const size = setup();
    size.world.product = { ...size.world.product!, height: 0 };
    expect(await size.tick()).toEqual(['failed']);
    expect(size.store.failureCode).toBe('NOT_READY_TO_BUILD');
  });
});

describe('cancel mid-step', () => {
  it('the vendor cancels during the draft call: the paid answer is discarded, nothing is built, written or enqueued', async () => {
    const t = setup();
    t.ai.script = [during(() => t.store.cancelFromOutside(), EXAMPLE_DRAFT)];
    expect(await t.tick()).toEqual(['lost']);
    expect(t.store).toMatchObject({ status: 'CANCELLED', failureCode: 'CANCELLED_BY_VENDOR' });
    expect(t.builder.builds).toBe(0);
    expect(t.storage.builds.size).toBe(0);
    expect(t.jobs.jobs).toEqual([]);
  });

  it('the vendor cancels during the build: build.glb is not written (the lease is renewed first, and is gone)', async () => {
    const t = setup();
    t.builder.build = async () => { t.store.cancelFromOutside(); return builtOutput(); };
    expect(await t.tick()).toEqual(['lost']);
    expect(t.storage.builds.size).toBe(0);
    expect(t.store.versions).toHaveLength(0);
  });
});

describe('worker jobs (D1, B4)', () => {
  it('a render deadline passing once sends the job again with try 2; passing twice fails the round as WORKER_TIMEOUT', async () => {
    const t = setup();
    await t.tick();
    const versionId = t.store.versions[0]!.id;
    t.store.passDeadline();
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', worker: { tries: 2, deadlinePassed: false } });
    expect(t.jobs.jobs.at(-1)).toEqual({ type: 'photo-model-render', versionId, tries: 2 });
    // A late result of try 1 writes nothing.
    expect(t.store.renderResult('READY', 1)).toBe(false);
    t.store.passDeadline();
    expect(await t.tick()).toEqual(['failed']);
    expect(t.store).toMatchObject({ status: 'FAILED', failureCode: 'WORKER_TIMEOUT' });
    expect(t.store.versions[0]).toMatchObject({ status: 'FAILED', failureCode: 'WORKER_TIMEOUT' });
    expect(t.jobs.jobs).toHaveLength(2);
  });

  it('a refused enqueue counts as the try: the deadline passes and the job is sent once more', async () => {
    const t = setup();
    t.jobs.refuse = true;
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.jobs.jobs).toEqual([]);
    t.jobs.refuse = false;
    t.store.passDeadline();
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.jobs.jobs).toEqual([{ type: 'photo-model-render', versionId: t.store.versions[0]!.id, tries: 2 }]);
  });

  it('a render failure ends the round; an unavailable Blender also pauses new runs, not claims', async () => {
    const failed = setup();
    await failed.tick();
    failed.store.renderResult({ failureCode: 'VALIDATION' });
    expect(await failed.tick()).toEqual(['failed']);
    expect(failed.store).toMatchObject({ status: 'FAILED', failureCode: 'VALIDATION' });
    expect(failed.pause.startsPausedUntil).toBe(0);

    const blender = setup();
    await blender.tick();
    blender.store.renderResult({ failureCode: 'BLENDER_UNAVAILABLE' });
    expect(await blender.tick()).toEqual(['failed']);
    expect(blender.store.failureCode).toBe('BLENDER_UNAVAILABLE');
    expect(blender.pause.startsPausedUntil).toBeGreaterThan(Date.now());
    expect(blender.pause.claimsPausedUntil).toBe(0);
  });

  it('plan rule 32(f): a run stored at SCAN_MEASURE whose deadline passed or whose job failed goes on to DRAFT; no scan job is sent again, nothing pauses', async () => {
    for (const result of ['DEADLINE', 'SCAN_UNREADABLE', 'BLENDER_UNAVAILABLE'] as const) {
      const t = setup({ scan: true });
      t.store.status = 'WAITING_WORKER';
      t.store.step = 'SCAN_MEASURE';
      t.store.work = { photoPlan: { photos: [0, 1, 2], edge: 1280 } };
      t.store.worker = result === 'DEADLINE'
        ? { tries: 1, done: false, failureCode: null, deadlinePassed: true }
        : { tries: 1, done: true, failureCode: result, deadlinePassed: false };
      expect(await t.tick()).toEqual(['waiting-worker']);
      expect(t.store).toMatchObject({ step: 'RENDER', scanMeasure: null });
      expect(t.jobs.jobs.map((job) => job.type)).toEqual(['photo-model-render']);
      expect(t.pause.startsPausedUntil).toBe(0);
    }
  });
});

describe('checks and questions (D5, D7)', () => {
  it('a FAIL check opens a closed question on the version, ahead of the model\'s own; its params are numbers', async () => {
    const t = setup();
    t.builder.table = testTable('PARTS_INTERSECT');
    await t.tick();
    const [version] = t.store.versions;
    expect((version!.input.checks as { code: string; level: string }[]).find((row) => row.code === 'PARTS_INTERSECT')).toMatchObject({ level: 'FAIL', question: true });
    expect(version!.questions.map((question) => [question.source, question.code, question.kind])).toEqual([['CHECK', 'PARTS_INTERSECT', 'YES_NO'], ['MODEL', 'UNCERTAIN', 'TEXT']]);
    expect(version!.questions[0]).toMatchObject({ params: { count: 2 }, text: null, options: [] });
  });
});

describe('build and storage faults', () => {
  it('a build thread that fails is tried again, counted; the third claim of the step fails the round', async () => {
    const t = setup();
    t.builder.outputs.push(new PhotoModelBuildError('TIMEOUT', 'x'), new PhotoModelBuildError('MEMORY', 'x'), new PhotoModelBuildError('FAILED', 'x'), new PhotoModelBuildError('FAILED', 'x'));
    // The first failure is in the claim that reached BUILD from PREPARE: it is not one of the step's own three claims.
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store).toMatchObject({ status: 'PENDING', step: 'BUILD', failureCode: 'INPUTS_UNREADABLE' });
    for (const outcome of ['delayed', 'delayed', 'failed']) {
      t.store.comeDue();
      expect(await t.tick()).toEqual([outcome]);
    }
    expect(t.store).toMatchObject({ status: 'FAILED', failureCode: 'INPUTS_UNREADABLE' });
    expect(t.builder.builds).toBe(4);
    // The draft was paid for once.
    expect(t.ai.calls).toHaveLength(1);
  });

  it('a build.glb that cannot be stored: no version, no job; tried again', async () => {
    const t = setup();
    t.storage.failPut = true;
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store).toMatchObject({ status: 'PENDING', step: 'BUILD', failureCode: 'STORAGE_UNAVAILABLE' });
    expect(t.store.versions).toHaveLength(0);
    t.storage.failPut = false;
    t.store.comeDue();
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.ai.calls).toHaveLength(1);
  });

  it('a process that died three times at one step is failed as INTERRUPTED before anything is claimed', async () => {
    const t = setup();
    for (let i = 0; i < 3; i++) { await t.store.claim(); t.store.lapse(); }
    const result = await t.runner.runOnce();
    expect(result).toMatchObject({ interrupted: 1, claimed: 0 });
    expect(t.store).toMatchObject({ status: 'FAILED', failureCode: 'INTERRUPTED' });
  });
});

describe('gate, pause and shutdown', () => {
  it('claims nothing while the gate is not ON or claims are paused', async () => {
    const t = setup();
    const gated = runnerWith({ ...t, store: t.store.asStore, service: { gate: () => 'BUILD_BUDGET_ZERO' } as never });
    expect(await gated.runner.runOnce()).toEqual({ gate: 'BUILD_BUDGET_ZERO', interrupted: 0, claimed: 0, outcomes: [] });
    t.pause.pauseClaims(60_000);
    expect(await t.tick()).toEqual([]);
    expect(t.store.status).toBe('PENDING');
  });

  it('shutdown aborts the call in flight (the client books it), the start stays counted and the run goes back to the queue', async () => {
    const t = setup({ script: [HANG] });
    const running = t.runner.runOnce();
    await t.ai.hanging;
    expect(t.store).toMatchObject({ status: 'RUNNING', roundTasks: ['draft'] });
    await t.runner.onModuleDestroy();
    expect((await running).outcomes).toEqual(['delayed']);
    expect(t.ai.calls[0]!.signal!.aborted).toBe(true);
    expect(t.store).toMatchObject({ status: 'PENDING', step: 'DRAFT', failureCode: 'AI_ABORTED', roundTasks: ['draft'] });
    // A stopped runner claims nothing more.
    t.store.comeDue();
    expect((await t.runner.runOnce()).claimed).toBe(0);
  });
});

describe('review of part 7', () => {
  /** A second runner on the same run and world: the next process after a deploy. */
  const nextProcess = (t: ReturnType<typeof setup>, script: AiStep[]) => {
    const ai = fakeAi(script);
    const { runner } = runnerWith({ store: t.store.asStore, ai, jobs: t.jobs, storage: t.storage, builder: t.builder, world: t.world });
    return { ai, tick: async () => (await runner.runOnce()).outcomes };
  };

  it('M2: consent withdrawn during the first call, whose answer cannot be read: the repair is NOT sent; the run is cancelled', async () => {
    const t = setup();
    t.ai.script = [during(() => { t.world.consent = false; }, 'no JSON at all'), { revised: EXAMPLE_DRAFT }];
    expect(await t.tick()).toEqual(['cancelled']);
    expect(t.store).toMatchObject({ status: 'CANCELLED', failureCode: 'CONSENT_WITHDRAWN' });
    expect(t.ai.calls).toHaveLength(1);
    expect(t.store.notes).toEqual(['+draft']);
    expect(t.builder.builds).toBe(0);
  });

  it('M2: the set ending or being replaced during the first call stops the second call the same way; and before the FIX call after a build', async () => {
    for (const [setId, code] of [[null, 'EVIDENCE_GONE'], [randomUUID(), 'SET_REPLACED']] as const) {
      const t = setup();
      t.ai.script = [during(() => { t.world.setId = setId; }, { boxes: 'none' }), { revised: EXAMPLE_DRAFT }];
      expect(await t.tick()).toEqual(['cancelled']);
      expect(t.store.failureCode).toBe(code);
      expect(t.ai.calls).toHaveLength(1);
    }
    // BUILD -> FIX in one claim: the consent is withdrawn while the build runs; the repair call of FIX is not sent.
    const t = setup({ script: [EXAMPLE_DRAFT, { revised: EXAMPLE_DRAFT }] });
    t.builder.build = async () => { t.world.consent = false; return unbuiltOutput(); };
    expect(await t.tick()).toEqual(['cancelled']);
    expect(t.store.failureCode).toBe('CONSENT_WITHDRAWN');
    expect(t.ai.calls).toHaveLength(1);
  });

  it('minor 13: a set replaced while the draft is written or built cancels the run as SET_REPLACED, and nothing is stored', async () => {
    const t = setup();
    t.ai.script = [during(() => { t.world.setId = randomUUID(); }, EXAMPLE_DRAFT)];
    expect(await t.tick()).toEqual(['cancelled']);
    expect(t.store).toMatchObject({ status: 'CANCELLED', failureCode: 'SET_REPLACED' });
    expect(t.storage.builds.size).toBe(0);
    expect(t.store.versions).toHaveLength(0);
  });

  it('the repair\'s first start is not sent once the product\'s booked spend has reached its cap (cap + one call is the bound)', async () => {
    const t = setup();
    t.ai.script = [during(() => { t.store.spentMicroUsd = 6_000_000n; }, 'no JSON at all'), { revised: EXAMPLE_DRAFT }];
    expect(await t.tick()).toEqual(['failed']);
    expect(t.store).toMatchObject({ status: 'FAILED', failureCode: 'PRODUCT_CAPPED' });
    expect(t.ai.calls).toHaveLength(1);
    expect(t.store.notes).toEqual(['+draft']);
    // One micro-dollar under the cap, the repair is sent.
    const under = setup();
    under.ai.script = [during(() => { under.store.spentMicroUsd = 5_999_999n; }, 'no JSON at all'), { revised: EXAMPLE_DRAFT }];
    expect(await under.tick()).toEqual(['waiting-worker']);
    expect(under.store.notes).toEqual(['+draft', '+repair']);
  });

  it('minor 2: the statement that keeps a paid draft fails once: it is written on the second try, and the draft is not paid for again', async () => {
    const t = setup();
    t.ai.script = [during(() => { t.store.failWrites = 1; }, EXAMPLE_DRAFT)];
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.ai.calls).toHaveLength(1);
    expect(t.store.versions[0]!.input.draft).toEqual(EXAMPLE_DRAFT);
    // The same for the unreadable answer kept for the repair.
    const repair = setup();
    repair.ai.script = [during(() => { repair.store.failWrites = 1; }, { boxes: 'none' }), { revised: EXAMPLE_DRAFT }];
    expect(await repair.tick()).toEqual(['waiting-worker']);
    expect(repair.store.notes).toEqual(['+draft', '+repair']);
  });

  it('minor 3: a deploy during a task\'s SECOND start does not fail the round: the start is given back and the next process sends it', async () => {
    const t = setup({ script: [new AiError('AI_TIMEOUT'), HANG] });
    expect(await t.tick()).toEqual(['delayed']);
    t.store.comeDue();
    const running = t.runner.runOnce();
    await t.ai.hanging;
    expect(t.store.roundTasks).toEqual(['draft', 'draft']);
    await t.runner.onModuleDestroy();
    expect((await running).outcomes).toEqual(['delayed']);
    expect(t.store).toMatchObject({ status: 'PENDING', step: 'DRAFT', failureCode: 'AI_ABORTED', roundTasks: ['draft'] });
    expect(t.store.notes).toEqual(['+draft', '+draft', '-draft']);
    // The next process: the second start again, and the round goes on.
    const next = nextProcess(t, [EXAMPLE_DRAFT]);
    t.store.comeDue();
    expect(await next.tick()).toEqual(['waiting-worker']);
    expect(next.ai.calls).toHaveLength(1);
  });

  it('minor 3: the start given back is a second start still: it is not sent with the product at its cap', async () => {
    const t = setup({ script: [new AiError('AI_TIMEOUT'), HANG] });
    await t.tick();
    t.store.comeDue();
    const running = t.runner.runOnce();
    await t.ai.hanging;
    await t.runner.onModuleDestroy();
    await running;
    // The aborted call was booked at its worst case.
    t.store.spentMicroUsd = 6_000_000n;
    const next = nextProcess(t, [EXAMPLE_DRAFT]);
    t.store.comeDue();
    expect(await next.tick()).toEqual(['failed']);
    expect(t.store.failureCode).toBe('PRODUCT_CAPPED');
    expect(next.ai.calls).toHaveLength(0);
  });

  it('minor 4: the process begins to stop between the note and the send: nothing is sent and the start is given back', async () => {
    const t = setup();
    t.store.beforeNote = () => { void t.runner.onModuleDestroy(); };
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.ai.calls).toHaveLength(0);
    expect(t.store.notes).toEqual(['+draft', '-draft']);
    expect(t.store).toMatchObject({ status: 'PENDING', step: 'DRAFT', failureCode: 'SHUTDOWN', roundTasks: [], attempts: 0 });
  });

  it('rule 19: a later round\'s version carries what the round changed against its base: a part that disappeared is a FAIL row (the wiring; no route queues such a round yet)', async () => {
    const t = setup();
    const shas = [0, 1, 2].map((index) => index.toString(16).padStart(2, '0').repeat(32));
    const before = structuredClone(EXAMPLE_DRAFT) as { boxes: Record<string, unknown>[] };
    before.boxes.push({ ...before.boxes[0]!, id: 'rail-left' }, { ...before.boxes[0]!, id: 'rail-right' });
    const baseVersionId = t.store.addReadyVersion(before as unknown as Record<string, unknown>, shas);
    // A SURFACE round that is already at BUILD with a draft that lost the two rails.
    t.store.roundOf = { origin: 'CORRECTION', layer: 'SURFACE', baseVersionId };
    t.store.step = 'BUILD';
    t.store.work = { photoPlan: { photos: [0, 1, 2], edge: 1280 }, draft: EXAMPLE_DRAFT };
    expect(await t.tick()).toEqual(['waiting-worker']);
    const rows = t.store.versions.at(-1)!.input.checks as { code: string; level: string; detail: { parts: string[]; count: number } }[];
    expect(rows.find((row) => row.code === 'PARTS_REMOVED')).toMatchObject({ level: 'FAIL', detail: { count: 2, parts: ['rail-left', 'rail-right'] } });
    expect(rows.find((row) => row.code === 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'FAIL' });
    // A first round has no such rows.
    const first = setup();
    await first.tick();
    expect((first.store.versions[0]!.input.checks as { code: string }[]).map((row) => row.code)).not.toContain('PARTS_REMOVED');
  });

  it('D4: the size question, were it asked, carries flat numbers a vendor may see', async () => {
    // Asked only once the size thresholds are calibrated (part 6); the parameters' shape is fixed here.
    const params = (await import('./runner-rules')).sizeQuestionParams({ scan: { long: 1502.4, short: 598, height: 2101 }, declared: { long: 1200, short: 600, height: 2100 } });
    expect(params).toEqual({ scanLongMm: 1502, scanShortMm: 598, scanHeightMm: 2101, declaredLongMm: 1200, declaredShortMm: 600, declaredHeightMm: 2100 });
  });
});
