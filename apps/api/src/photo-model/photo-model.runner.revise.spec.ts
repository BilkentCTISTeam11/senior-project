import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { AiError } from '../ai/ai.errors';
import type { AiRequest } from '../ai/ai.types';
import { MemoryRunStore } from './__fixtures__/memory-run-store';
import {
  during, EXAMPLE_DRAFT, EXAMPLE_SIZE, fakeAi, fakeBuilder, fakeJobs, fakeStorage, runnerWith, testPhoto, testRender, unbuiltOutput, type AiStep, type FakeWorld,
} from './__fixtures__/runner-fakes';
import { hasScoreKey } from './run-state';
import { PHOTO_MODEL_VIEWS } from './storage-keys';

/**
 * OC-10a part 9: the runner's rounds after the first (REVISE) on a run held in memory, with a scripted client. The same
 * round runs against the real stores in `test/photo-model-runner.db-check.ts`.
 */
let photos: Buffer[];
let render: Buffer;
beforeAll(async () => {
  photos = await Promise.all(['#e9e4da', '#b0a090', '#404040', '#806040', '#204060', '#a0a0a0', '#303030', '#c0c0c0', '#102030', '#506070', '#708090', '#90a0b0'].map((colour) => testPhoto(colour, 96)));
  render = await testRender('#777777', 96);
});

const VENDOR = randomUUID();
const sha = (index: number) => index.toString(16).padStart(2, '0').repeat(32);
const rect = { x: 0.1, y: 0.2, w: 0.5, h: 0.4 };

/** A run with one rendered version (the base), its six renders stored, and `frameCount` photos in its live set. */
function setup(options: { script?: AiStep[]; frameCount?: number; baseFrames?: number; base?: Record<string, unknown>; baseChecks?: unknown[] } = {}) {
  const store = new MemoryRunStore({ productId: randomUUID(), vendorId: VENDOR, evidenceId: randomUUID(), scanAssetId: null });
  const frames = photos.slice(0, options.frameCount ?? 3);
  const slots = frames.map((_frame, index) => (['FRONT', 'DIAGONAL_LEFT', 'SIDE'][index] ?? 'CLOSEUP'));
  const world: FakeWorld = {
    product: { id: store.ids.productId, vendorId: VENDOR, name: 'P', category: 'c', ...EXAMPLE_SIZE, object: true, vendorApproved: true },
    allowed: true, consent: true, setId: store.ids.evidenceId, slots, frames, framesGone: false,
  };
  const ai = fakeAi(options.script ?? []);
  const jobs = fakeJobs();
  const storage = fakeStorage();
  const builder = fakeBuilder();
  const { runner } = runnerWith({ store: store.asStore, ai, jobs, storage, builder, world });
  // The base: rendered, its six views in the review bucket, its draft the example's.
  const baseVersionId = store.addReadyVersion(structuredClone(options.base ?? EXAMPLE_DRAFT), Array.from({ length: options.baseFrames ?? 3 }, (_unused, index) => sha(index)), {
    renders: true, checks: options.baseChecks ?? [],
  });
  for (const view of PHOTO_MODEL_VIEWS) storage.objects.set(store.versions[0]!.renders!.find((entry) => entry.view === view)!.key, render);
  store.status = 'READY';
  store.step = 'READY';
  store.roundId = null;
  const tick = async () => (await runner.runOnce()).outcomes;
  return { store, world, ai, jobs, storage, builder, runner, tick, baseVersionId };
}

/** A revise answer: the plan, the corrected blueprint, the model's questions. */
const answer = (revised: unknown = EXAMPLE_DRAFT, questions: unknown[] = []) => ({ plan: [{ point: 1, seen: 'x', photos: [0], measured: '', change: 'boxes' }], revised, questions });
const textOf = (call: AiRequest<unknown>): string => (call.messages[0]!.content.at(-1) as { text: string }).text;
const labelsOf = (call: AiRequest<unknown>): string[] => call.messages[0]!.content.filter((block) => block.type === 'text').map((block) => (block as { text: string }).text.slice(0, 28)).slice(0, -1);
const imagesOf = (call: AiRequest<unknown>) => call.messages[0]!.content.filter((block) => block.type === 'image') as { cache?: true; data: string }[];
const rowsOf = (store: MemoryRunStore) => store.versions.at(-1)!.input.checks as { code: string; level: string; detail: Record<string, unknown> }[];

describe('a correction round (PARTS, SURFACE) to READY', () => {
  it('PREPARE, REVISE and BUILD in one claim; the call carries the photos, the sheet, one image per marked point and the round\'s points; READY after the render', async () => {
    const questions = [{ kind: 'YES_NO', subject: 'PART_PRESENT', part: '', text: 'Arkada bir panel var mı?', options: [], photo: null }];
    const t = setup({ script: [answer(EXAMPLE_DRAFT, questions)] });
    t.store.queue({
      origin: 'CORRECTION', layer: 'PARTS', baseVersionId: t.baseVersionId,
      points: [
        { text: 'Üç çubuk küçük halkaya birleşir', photo: { index: 1, rect }, render: { versionId: t.baseVersionId, view: 'front_left', rect }, counts: { BARS_AT_MARK: 3 } },
        { text: 'Bu bir L olmalı, üçgen değil', photo: null, render: null, counts: { LEGS: 4 } },
      ],
    });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+revise']);
    const [call] = t.ai.calls;
    // The revise task's limits, the run's operation, high effort.
    expect(call).toMatchObject({ feature: 'capture-build', leaseScope: 'build', operationId: `pm-${t.store.id}`, effort: 'high', maxTokens: 32_000, timeoutMs: 365_000 });
    // Photos first in set order, then the sheet, then the one point that marked something; two cache flags: the last photo and the last image.
    expect(labelsOf(call!)).toEqual(['Photo 0', 'Photo 1', 'Photo 2', 'The current model, six views', 'Image 1 after the sheet']);
    expect(imagesOf(call!).map((image) => image.cache === true)).toEqual([false, false, true, false, true]);
    // The sheet and the look are made from the base version's own render keys.
    expect(t.storage.reads).toHaveLength(6);
    const text = textOf(call!);
    expect(text).toContain('<corrections>\n1. Üç çubuk küçük halkaya birleşir [marked: photo 1; model view front left; image 1 after the sheet]\n2. Bu bir L olmalı, üçgen değil\n</corrections>');
    expect(text).toContain('- exactly 4 pieces of the product stand on the floor');
    expect(text).toContain('- exactly 3 bars meet inside the region marked with the correction "Üç çubuk küçük halkaya birleşir"');
    expect(text).toContain('The program does not count them in this round');
    expect(text).toContain('These corrections are about the parts');
    expect(text).toContain(JSON.stringify(EXAMPLE_DRAFT));
    expect(text).not.toContain('<earlier>');

    // The version: its parent is the base, its origin the round's; the round's own rows are there; the model's questions are its questions.
    const version = t.store.versions.at(-1)!;
    expect(version).toMatchObject({ parentVersionId: t.baseVersionId, origin: 'CORRECTION', status: 'RENDERING' });
    expect(rowsOf(t.store).map((row) => row.code)).toEqual(expect.arrayContaining(['PARTS_REMOVED', 'CHANGED_OUTSIDE_LAYER', 'COUNTS_UNCHECKED']));
    expect(rowsOf(t.store).find((row) => row.code === 'COUNTS_UNCHECKED')).toMatchObject({ level: 'NOT_CHECKED', layer: 'structure', detail: { keys: ['LEGS', 'BARS_AT_MARK'] } });
    // The base's uncertain sentence was asked already; the version asks only what the answer asks.
    expect(version.questions).toEqual([expect.objectContaining({ source: 'MODEL', code: 'MODEL_PART_PRESENT', kind: 'YES_NO', text: 'Arkada bir panel var mı?' })]);
    expect(version.input.draft).not.toHaveProperty('plan');
    expect(hasScoreKey(version.input)).toBe(false);
    expect(t.jobs.jobs).toEqual([{ type: 'photo-model-render', versionId: version.id, tries: 1 }]);

    expect(t.store.renderResult('READY')).toBe(true);
    expect(await t.tick()).toEqual(['ready']);
    expect(t.store).toMatchObject({ status: 'READY', step: 'READY', roundId: null, failureCode: null });
    expect(t.ai.calls).toHaveLength(1);
  });

  it('an answer that cannot be read is repaired once, with the same task and what was wrong; a second unusable answer fails the round back to READY', async () => {
    const t = setup({ script: ['not an object', answer()] });
    t.store.queue({ origin: 'CORRECTION', layer: 'SURFACE', baseVersionId: t.baseVersionId, points: [{ text: 'Renk daha koyu', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+revise', '+repair']);
    const repair = t.ai.calls[1]!;
    // The repair is the revise task again (the corrections travel with it), at the revise task's limits.
    expect(repair.maxTokens).toBe(32_000);
    expect(textOf(repair)).toContain('Renk daha koyu');
    expect(textOf(repair)).toContain('Your previous answer to this task could not be used');
    expect(textOf(repair)).toContain('These corrections are about the surfaces');

    const twice = setup({ script: [{ plan: [] }, { revised: { boxes: 'none' } }] });
    twice.store.queue({ origin: 'CORRECTION', layer: 'SURFACE', baseVersionId: twice.baseVersionId, points: [{ text: 'Renk daha koyu', photo: null, render: null, counts: null }] });
    expect(await twice.tick()).toEqual(['failed']);
    // A failed later round: back to READY with the round's code; the earlier version stands.
    expect(twice.store).toMatchObject({ status: 'READY', failureCode: 'DRAFT_UNUSABLE', roundId: null });
    expect(twice.ai.calls).toHaveLength(2);
    expect(twice.store.versions).toHaveLength(1);
  });

  it('a revised blueprint that reads but does not build: FIX re-sends the round\'s task with that blueprint and the build\'s notes (three calls at most)', async () => {
    const t = setup({ script: [answer(), answer()] });
    t.builder.outputs.push(unbuiltOutput());
    t.store.queue({ origin: 'CORRECTION', layer: 'PARTS', baseVersionId: t.baseVersionId, points: [{ text: 'Raf daha alçak', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(t.store.notes).toEqual(['+revise', '+repair']);
    const repair = textOf(t.ai.calls[1]!);
    expect(repair).toContain('nothing was built');
    expect(repair).toContain('The blueprint it carried, which the program could not build');
    expect(repair).toContain('Raf daha alçak');
    expect(t.builder.builds).toBe(2);
  });

  it('rule 19: a revise that removes a part makes a PARTS_REMOVED FAIL on the new version, which the vendor confirms or corrects (nothing is put back)', async () => {
    const without = structuredClone(EXAMPLE_DRAFT) as { boxes: { id: string }[] };
    without.boxes = without.boxes.filter((box) => box.id !== 'plinth');
    const t = setup({ script: [answer(without)] });
    t.store.queue({ origin: 'CORRECTION', layer: 'SURFACE', baseVersionId: t.baseVersionId, points: [{ text: 'Kapaklar daha açık renk', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    const rows = rowsOf(t.store);
    expect(rows.find((row) => row.code === 'PARTS_REMOVED')).toMatchObject({ level: 'FAIL', detail: { parts: ['plinth'] } });
    expect(rows.find((row) => row.code === 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'FAIL' });
    expect((t.store.versions.at(-1)!.input.draft as { boxes: { id: string }[] }).boxes.map((box) => box.id)).toEqual(['body']);
  });

  it('a FRAME correction is part 8\'s: it fails as ROUND_NOT_SUPPORTED before any call, and the run is READY again', async () => {
    const t = setup();
    t.store.queue({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: t.baseVersionId, points: [{ text: 'x', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['failed']);
    expect(t.store).toMatchObject({ status: 'READY', failureCode: 'ROUND_NOT_SUPPORTED' });
    expect(t.ai.calls).toHaveLength(0);
  });
});

describe('every earlier sentence and stated count of the run (owner, part 4)', () => {
  it('the second round\'s call carries the first round\'s sentences and counts; a failed round\'s are left out', async () => {
    const t = setup({ script: [answer(), new AiError('AI_REFUSAL'), answer()] });
    t.store.queue({ origin: 'CORRECTION', layer: 'PARTS', baseVersionId: t.baseVersionId, points: [{ text: 'Minder havada duruyor', photo: null, render: null, counts: { CUSHIONS: 1 } }] });
    await t.tick();
    t.store.renderResult('READY');
    expect(await t.tick()).toEqual(['ready']);
    const second = t.store.versions.at(-1)!.id;
    // A round that fails: its sentence made nothing.
    t.store.queue({ origin: 'CORRECTION', layer: 'PARTS', baseVersionId: second, points: [{ text: 'Bu cümle hiçbir sürüm yapmadı', photo: null, render: null, counts: { DOORS: 9 } }] });
    expect(await t.tick()).toEqual(['failed']);
    t.store.queue({ origin: 'CORRECTION', layer: 'SURFACE', baseVersionId: second, points: [{ text: 'Kumaş daha açık', photo: null, render: null, counts: { CUSHIONS: 2 } }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    const text = textOf(t.ai.calls.at(-1)!);
    expect(text).toContain('<earlier>\n1. Minder havada duruyor\n</earlier>');
    expect(text).toContain('<corrections>\n1. Kumaş daha açık\n</corrections>');
    expect(text).not.toContain('hiçbir sürüm');
    expect(text).not.toContain('exactly 9 doors');
    // The newer count of a key replaces the older one.
    expect(text).toContain('- exactly 2 cushions');
    expect(text).not.toContain('- exactly 1 cushions');
  });
});

describe('an answer round and an added-photos round', () => {
  it('ANSWER: the answers are stated facts in the task; the version has no layer and may change anything (the row says OK)', async () => {
    const t = setup({ script: [answer()] });
    const model = t.store.addQuestion(t.baseVersionId, { source: 'MODEL', code: 'MODEL_LEG_COUNT', kind: 'COUNT', text: 'Kaç ayak var?' });
    const check = t.store.addQuestion(t.baseVersionId, { source: 'CHECK', code: 'PART_FLOATS', kind: 'YES_NO' });
    t.store.queue({ origin: 'ANSWER', baseVersionId: t.baseVersionId, answers: [{ questionId: model, answer: { count: 3 } }, { questionId: check, answer: { yes: false } }] });
    expect(await t.tick()).toEqual(['waiting-worker']);
    const text = textOf(t.ai.calls[0]!);
    expect(text).toContain('<answers>\n- asked "Kaç ayak var?"; answered 3\n- asked whether a part that rests on nothing');
    expect(text).toContain('answered no\n</answers>');
    expect(text).toContain('This round has no corrections of its own: it carries the person\'s answers');
    expect(text).not.toContain('<corrections>');
    expect(labelsOf(t.ai.calls[0]!)).toEqual(['Photo 0', 'Photo 1', 'Photo 2', 'The current model, six views']);
    expect(t.store.versions.at(-1)).toMatchObject({ origin: 'ANSWER', parentVersionId: t.baseVersionId });
    expect(rowsOf(t.store).find((row) => row.code === 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'OK' });
  });

  it('ANSWER that fails: back to READY with the code, and the answers are open again', async () => {
    const t = setup({ script: [new AiError('AI_REFUSAL')] });
    const question = t.store.addQuestion(t.baseVersionId, { source: 'MODEL', code: 'MODEL_OTHER', kind: 'TEXT', text: 'Arkası nasıl?' });
    t.store.queue({ origin: 'ANSWER', baseVersionId: t.baseVersionId, answers: [{ questionId: question, answer: { text: 'düz' } }] });
    expect(await t.tick()).toEqual(['failed']);
    expect(t.store).toMatchObject({ status: 'READY', failureCode: 'AI_REFUSAL' });
    expect(t.store.questionRows[0]).toMatchObject({ status: 'OPEN', answer: null, answerRoundId: null });
  });

  it('PHOTOS_ADDED: the added photos are sent and named; the new version is built from the grown set', async () => {
    const t = setup({ script: [answer()], frameCount: 5, baseFrames: 3 });
    t.store.queue({ origin: 'PHOTOS_ADDED', baseVersionId: t.baseVersionId });
    expect(await t.tick()).toEqual(['waiting-worker']);
    const call = t.ai.calls[0]!;
    expect(labelsOf(call).slice(0, 5)).toEqual(['Photo 0', 'Photo 1', 'Photo 2', 'Photo 3', 'Photo 4']);
    expect(textOf(call)).toContain('Photos added since the current model was made: Photo 3, Photo 4.');
    expect(t.store.versions.at(-1)!.input.frameShas).toHaveLength(5);
    expect(t.store.versions.at(-1)).toMatchObject({ origin: 'PHOTOS_ADDED' });
  });
});

describe('limits and the re-checks of part 7', () => {
  it('D9: the largest revise round (12 photos, the sheet, five marked points) is 18 images, never more than 20, within 48 blocks', async () => {
    const t = setup({ script: [answer()], frameCount: 12, baseFrames: 12 });
    t.store.queue({
      origin: 'CORRECTION', layer: 'PARTS', baseVersionId: t.baseVersionId,
      points: Array.from({ length: 5 }, (_unused, index) => ({ text: `nokta ${index}`, photo: { index: 11 - index, rect }, render: { versionId: t.baseVersionId, view: 'front' as const, rect }, counts: null })),
    });
    expect(await t.tick()).toEqual(['waiting-worker']);
    const call = t.ai.calls[0]!;
    expect(imagesOf(call)).toHaveLength(18);
    expect(call.messages[0]!.content.length).toBeLessThanOrEqual(48);
    expect(imagesOf(call).filter((image) => image.cache).length).toBe(2);
  });

  it('the consent withdrawn during the revise call, whose answer cannot be read: the repair is not sent; the run is cancelled', async () => {
    const t = setup();
    t.ai.script = [during(() => { t.world.consent = false; }, 'not an object')];
    t.store.queue({ origin: 'CORRECTION', layer: 'PARTS', baseVersionId: t.baseVersionId, points: [{ text: 'x', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['cancelled']);
    expect(t.store).toMatchObject({ status: 'CANCELLED', failureCode: 'CONSENT_WITHDRAWN' });
    expect(t.ai.calls).toHaveLength(1);
    expect(t.store.notes).toEqual(['+revise']);
  });

  it('renders that cannot be read are tried again, counted; nothing is sent meanwhile', async () => {
    const t = setup({ script: [answer()] });
    t.storage.failGet = true;
    t.store.queue({ origin: 'CORRECTION', layer: 'PARTS', baseVersionId: t.baseVersionId, points: [{ text: 'x', photo: null, render: null, counts: null }] });
    expect(await t.tick()).toEqual(['delayed']);
    expect(t.store).toMatchObject({ status: 'PENDING', step: 'PREPARE', failureCode: 'STORAGE_UNAVAILABLE' });
    expect(t.ai.calls).toHaveLength(0);
    t.storage.failGet = false;
    t.store.comeDue();
    expect(await t.tick()).toEqual(['waiting-worker']);
  });
});
