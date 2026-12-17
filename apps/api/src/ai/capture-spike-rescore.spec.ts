import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { spikeCostMicroUsd, spikeWorstCaseMicroUsd } from '../../test/live/capture/pricing';
import { REFEREE_V2_SCHEMA, REFEREE_V2_VIEWS, refereeTask, refereeV2Of, refereeV2Task, reviewOf, SCORE_SCHEMA } from '../../test/live/capture/spike-prompts';
import { closeupsOfLooks, inputsHash, looksOf, newerThan, refereeCalls, rescoreCellName, sceneEngineStale, scoreSpreads, sourceCells, spread, spreadCell } from '../../test/live/capture/rescore';
import { estimateImageTokens, estimatePromptTokens } from '../photo-model/image-budget';
import type { ProductFacts } from '../photo-model/prompts';

/**
 * OC-01c step A: the parts of the capture spike's rescore mode that need no network. The spike itself is an opt-in
 * live test; these helpers decide what it reserves, reads and reports, so they are tested here, in the ordinary run.
 */
const WARDROBE: ProductFacts = { name: 'Wardrobe', category: 'gardirop', width: 2.064, depth: 0.574, height: 2.16 };

describe('OC-01c referee with sub-scores', () => {
  it('reads an answer, keeps scores inside 0..100 and at most six notes', () => {
    expect(refereeV2Of({ score: 82, layout: 90, detail: 55, materials: 78, notes: ['detail: no band'] })).toEqual({ score: 82, layout: 90, detail: 55, materials: 78, notes: ['detail: no band'] });
    expect(refereeV2Of({ score: 81.6, layout: 140, detail: -3, materials: 0, notes: [] })).toEqual({ score: 82, layout: 100, detail: 0, materials: 0, notes: [] });
    const many = refereeV2Of({ score: 1, layout: 2, detail: 3, materials: 4, notes: ['a', 7, '', ' ', 'b', 'c', 'd', 'e', 'f', 'g'] });
    expect(many?.notes).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(refereeV2Of({ score: 1, layout: 2, detail: 3, materials: 4 })?.notes).toEqual([]);
  });

  it('gives null for anything that lacks one of the four scores', () => {
    expect(refereeV2Of(null)).toBeNull();
    expect(refereeV2Of('82')).toBeNull();
    expect(refereeV2Of([{ score: 1, layout: 2, detail: 3, materials: 4 }])).toBeNull();
    expect(refereeV2Of({ score: 82, layout: 90, detail: 55, notes: [] })).toBeNull();
    expect(refereeV2Of({ score: 82, layout: 90, detail: '55', materials: 78, notes: [] })).toBeNull();
    expect(refereeV2Of({ score: 82, layout: 90, detail: Number.NaN, materials: 78, notes: [] })).toBeNull();
    // The first referee's answer is not a second referee's answer, and the other way round.
    expect(refereeV2Of({ score: 82, verdict: 'accept', issues: [], noteTr: '', revised: null })).toBeNull();
    expect(reviewOf({ score: 82, layout: 90, detail: 55, materials: 78, notes: [] })).toBeNull();
  });

  it('has a schema a structured output accepts: closed, everything required, no numeric or length limits', () => {
    expect(REFEREE_V2_SCHEMA.additionalProperties).toBe(false);
    expect(REFEREE_V2_SCHEMA.required).toEqual(['score', 'layout', 'detail', 'materials', 'notes']);
    expect(Object.keys(REFEREE_V2_SCHEMA.properties)).toEqual(REFEREE_V2_SCHEMA.required);
    for (const name of ['score', 'layout', 'detail', 'materials'] as const) expect(REFEREE_V2_SCHEMA.properties[name].type).toBe('integer');
    expect(REFEREE_V2_SCHEMA.properties.notes).toMatchObject({ type: 'array', items: { type: 'string' } });
    expect(JSON.stringify(REFEREE_V2_SCHEMA)).not.toMatch(/"(minimum|maximum|multipleOf|minLength|maxLength|minItems|maxItems)"/);
  });

  it('explains the images, gives each sub-score its own four bands and says what does not count', () => {
    const task = refereeV2Task(WARDROBE);
    expect(task).toContain('Product: Wardrobe (gardirop).');
    expect(task).toContain('Measured box: W 2064 mm, D 574 mm, H 2160 mm.');
    // One image per look, photo on the left and render on the right; then the sheet with the views in order.
    expect(task).toMatch(/left half .* cut from one of the photos; the right half is the model's render of the same part/);
    expect(task).toContain(`Top row: ${REFEREE_V2_VIEWS.slice(0, 3).join(', ')}. Bottom row: ${REFEREE_V2_VIEWS.slice(3).join(', ')}.`);
    for (const name of ['score', 'layout', 'detail', 'materials', 'notes']) expect(task).toContain(`\n\n${name}: `);
    // The overall score keeps the system prompt's rubric; the three sub-scores carry their own bands.
    expect(task).toContain('exactly as the rubric under "Reviewing a model" above defines it');
    for (const band of ['- 90 and above: ', '- 70 to 89: ', '- 50 to 69: ', '- below 50: ']) expect(task.split(band)).toHaveLength(4);
    expect(task).toMatch(/does not count.*studio lighting.*what a mirror or glass reflects/s);
    expect(task).toContain('at most 6 short sentences');
    // No cap is written into the rubric: a combined figure is derived in code.
    expect(task).not.toMatch(/cannot exceed|at most the|capped/i);
  });

  it('leaves the first referee as it was', () => {
    expect(refereeTask(WARDROBE)).toBe(
      'Task: score the model in the renders above against the photos. There is nothing to revise: revised is null.\nProduct: Wardrobe (gardirop).\nMeasured box: W 2064 mm, D 574 mm, H 2160 mm.',
    );
    expect(SCORE_SCHEMA.required).toEqual(['score', 'verdict', 'issues', 'noteTr', 'revised']);
    expect(SCORE_SCHEMA.properties.revised).toEqual({ type: 'null' });
  });
});

describe('OC-01c reserve for images of a known size', () => {
  it('counts a composed look and the sheet of renders by their pixels, with headroom', () => {
    expect(estimateImageTokens(1024, 512)).toBe(874);
    expect(estimateImageTokens(1536, 1024)).toBe(2622);
    // Above what either pixel rate in use would bill, and well under the flat figure for a photo.
    for (const [width, height] of [[1024, 512], [1536, 1024], [640, 640], [960, 1280]] as const) {
      expect(estimateImageTokens(width, height)).toBeGreaterThan((width * height) / 750);
      expect(estimateImageTokens(width, height)).toBeGreaterThan((width * height) / 784);
    }
    expect(estimateImageTokens(1024, 512)).toBeLessThan(2400);
    // The API shrinks what is larger than 3.75 megapixels; a size that is not a number is taken as the largest.
    expect(estimateImageTokens(8000, 6000)).toBe(6250);
    expect(estimateImageTokens(Number.NaN, 512)).toBe(6250);
    expect(estimateImageTokens(0, 512)).toBe(0);
  });

  it('adds them to the prompt estimate and leaves an estimate without them unchanged', () => {
    const before = estimatePromptTokens({ textChars: 30_000, photos: 12, renders: 6 });
    expect(before).toBe(10_000 + 28_800 + 4_200 + 500);
    expect(estimatePromptTokens({ textChars: 30_000, photos: 12, renders: 6, images: [] })).toBe(before);
    // A rescore call: eight photos, six looks, one sheet and the task; no PNG render.
    const looks = Array.from({ length: 6 }, () => ({ width: 1024, height: 512 }));
    const prompt = estimatePromptTokens({ textChars: 30_000, photos: 8, renders: 0, images: [...looks, { width: 1536, height: 1024 }] });
    expect(prompt).toBe(10_000 + 8 * 2_400 + 6 * 874 + 2_622 + 500);
    // Counted as photos they would reserve more than twice as much for the same seven images.
    expect(6 * 874 + 2_622).toBeLessThan((7 * 2_400) / 2);
    // The reserve still covers any split of that prompt between plain, written and read input.
    const reserve = spikeWorstCaseMicroUsd('claude-opus-5-5', prompt, 6_000);
    for (const usage of [
      { inputTokens: prompt, outputTokens: 6_000, cacheWriteTokens: 0, cacheReadTokens: 0 },
      { inputTokens: 0, outputTokens: 6_000, cacheWriteTokens: prompt, cacheReadTokens: 0 },
      { inputTokens: 3_000, outputTokens: 2_000, cacheWriteTokens: 8_000, cacheReadTokens: prompt - 11_000 },
    ]) expect(spikeCostMicroUsd('claude-opus-5-5', usage)).toBeLessThanOrEqual(reserve);
  });
});

describe('OC-01c rescore bookkeeping', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oc01c-rescore-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('asks the referee three times unless told 1 to 5', () => {
    expect(refereeCalls(undefined)).toBe(3);
    expect(refereeCalls('')).toBe(3);
    expect(refereeCalls('1')).toBe(1);
    expect(refereeCalls('5')).toBe(5);
    for (const raw of ['0', '6', '2.5', 'many', '-1']) expect(refereeCalls(raw)).toBe(3);
  });

  it('reports the median and the range of the usable answers', () => {
    expect(spread([70, 90, 80])).toEqual({ values: [70, 90, 80], median: 80, min: 70, max: 90 });
    expect(spread([70, 85])).toEqual({ values: [70, 85], median: 77.5, min: 70, max: 85 });
    expect(spread([null, 64, null])).toEqual({ values: [null, 64, null], median: 64, min: 64, max: 64 });
    expect(spread([null, null])).toEqual({ values: [null, null], median: null, min: null, max: null });
    expect(spread([])).toEqual({ values: [], median: null, min: null, max: null });
    const scores = scoreSpreads([
      { score: 80, layout: 90, detail: 40, materials: 70, notes: [] },
      null,
      { score: 84, layout: 90, detail: 55, materials: 75, notes: [] },
      { score: 82, layout: 90, detail: 45, materials: 60, notes: [] },
    ]);
    expect(scores.detail).toEqual({ values: [40, null, 55, 45], median: 45, min: 40, max: 55 });
    expect(Object.keys(scores)).toEqual(['score', 'layout', 'detail', 'materials']);
    expect(spreadCell(scores.detail)).toBe('45 (40-55)');
    expect(spreadCell(scores.layout)).toBe('90');
    expect(spreadCell(spread([null]))).toBeNull();
  });

  it('reads the looks of a product and derives the close-up list from them', () => {
    const look = { id: 'band', what: ' The routed band ', photo: 2, rect: { left: 0.7, top: 0.6, right: 0.95, bottom: 0.7 }, region: { view: 'front', x: { min: 1720, max: 2064 }, y: { min: 760, max: 980 } } };
    const looks = looksOf([look, { ...look, id: 'handle' }]);
    expect(looks[0]).toEqual({ id: 'band', what: 'The routed band', region: look.region });
    expect(closeupsOfLooks(looks)).toEqual([
      { id: 'band', view: 'front', x: { min: 1720, max: 2064 }, y: { min: 760, max: 980 } },
      { id: 'handle', view: 'front', x: { min: 1720, max: 2064 }, y: { min: 760, max: 980 } },
    ]);
    expect(() => looksOf({})).toThrow(/list of 1 to 8 looks/);
    expect(() => looksOf([])).toThrow(/list of 1 to 8 looks/);
    expect(looksOf(Array.from({ length: 8 }, (_, i) => ({ ...look, id: `l${i}` })))).toHaveLength(8);
    expect(() => looksOf(Array.from({ length: 9 }, (_, i) => ({ ...look, id: `l${i}` })))).toThrow(/list of 1 to 8 looks/);
    expect(() => looksOf([look, look])).toThrow(/used twice/);
    expect(() => looksOf([{ ...look, id: '../x' }])).toThrow(/no usable id/);
    expect(() => looksOf([{ ...look, what: '' }])).toThrow(/"band" needs a short text/);
    // A look may be of the left side or the back; its view goes to the close-up as it is.
    const side = looksOf([{ ...look, region: { ...look.region, view: 'left' } }, { ...look, id: 'bar', region: { ...look.region, view: 'back' } }]);
    expect(closeupsOfLooks(side).map((closeup) => closeup.view)).toEqual(['left', 'back']);
    expect(() => looksOf([{ ...look, region: { ...look.region, view: 'top' } }])).toThrow(/front, left or back region/);
    expect(() => looksOf([{ ...look, region: { view: 'front', x: { min: 0 }, y: look.region.y } }])).toThrow(/front, left or back region/);
    expect(() => looksOf([null])).toThrow(/no usable id/);
  });

  it('finds the cells of earlier runs that have a done.json, and nothing else', () => {
    const spike = join(dir, '_spike');
    const cell = (run: string, product: string, model: string, done = true) => {
      mkdirSync(join(spike, run, product, model), { recursive: true });
      if (done) writeFileSync(join(spike, run, product, model, 'done.json'), '{}');
    };
    cell('owner-3b', 'wardrobe', 'claude-opus-5-5');
    cell('owner-3b', 'wardrobe', 'claude-haiku-5-5');
    cell('owner-3b', 'wardrobe', 'claude-sonnet-5-5', false);
    cell('owner-3b', 'wardrobe', '_anchors');
    cell('owner-3b', 'wardrobe', 'rescore');
    cell('owner-3b', 'table', 'claude-opus-5-5');
    cell('owner-1a', 'wardrobe', 'claude-opus-5-5');
    writeFileSync(join(spike, 'owner-3b', 'wardrobe', 'notes.txt'), '');
    // Runs in the order asked for, models by name; a run or a product that is not there gives nothing.
    expect(sourceCells(spike, ['owner-3b', 'owner-1a', 'owner-9z'], ['wardrobe', 'sofa'], null)).toEqual([
      { sourceRun: 'owner-3b', product: 'wardrobe', model: 'claude-haiku-5-5' },
      { sourceRun: 'owner-3b', product: 'wardrobe', model: 'claude-opus-5-5' },
      { sourceRun: 'owner-1a', product: 'wardrobe', model: 'claude-opus-5-5' },
    ]);
    expect(sourceCells(spike, ['owner-3b'], ['wardrobe', 'table'], ['claude-opus-5-5'])).toEqual([
      { sourceRun: 'owner-3b', product: 'table', model: 'claude-opus-5-5' },
      { sourceRun: 'owner-3b', product: 'wardrobe', model: 'claude-opus-5-5' },
    ]);
    // A run id is a plain name: nothing is read through a path.
    expect(sourceCells(dir, ['_spike/owner-3b', '../x', ''], ['wardrobe'], null)).toEqual([]);
    expect(rescoreCellName({ sourceRun: 'owner-3b', model: 'claude-opus-5-5' })).toBe('rescore/owner-3b/claude-opus-5-5');
  });

  it('hashes everything that decides what a stored answer means', () => {
    const parts = { referee: 'claude-opus-5-5', effort: 'medium', task: 'task', schema: REFEREE_V2_SCHEMA, looks: '[]', draft: '{}', surface: 'on', photos: [Buffer.from('a'), Buffer.from('b')] };
    const hash = inputsHash(parts);
    expect(hash).toMatch(/^[0-9a-f]{24}$/);
    expect(inputsHash({ ...parts, photos: [Buffer.from('a'), Buffer.from('b')] })).toBe(hash);
    const changed = [
      { ...parts, referee: 'claude-sonnet-5-5' }, { ...parts, effort: 'high' }, { ...parts, task: 'task ' }, { ...parts, schema: {} }, { ...parts, looks: '[ ]' },
      { ...parts, draft: '{ }' }, { ...parts, surface: 'off' }, { ...parts, photos: [Buffer.from('b'), Buffer.from('a')] }, { ...parts, photos: [Buffer.from('a')] },
    ].map(inputsHash);
    expect(new Set([hash, ...changed]).size).toBe(changed.length + 1);
  });

  it('fails the preflight when a blueprint source is newer than the built scene engine', () => {
    expect(newerThan([{ path: 'a.ts', mtimeMs: 10 }, { path: 'b.ts', mtimeMs: 30 }], 20)).toEqual(['b.ts']);
    expect(newerThan([{ path: 'a.ts', mtimeMs: 10 }], 10)).toEqual([]);
    expect(newerThan([{ path: 'a.ts', mtimeMs: 10 }], null)).toEqual(['a.ts']);

    const repo = join(dir, 'repo');
    const sources = join(repo, 'packages', 'scene-engine', 'src', 'blueprint');
    const dist = join(repo, 'packages', 'scene-engine', 'dist');
    expect(sceneEngineStale(repo)).toMatch(/^preflight: .*blueprint is missing/);
    mkdirSync(join(sources, 'nested'), { recursive: true });
    const at = (path: string, seconds: number) => {
      writeFileSync(path, '');
      utimesSync(path, seconds, seconds);
    };
    at(join(sources, 'build.ts'), 1_000);
    at(join(sources, 'nested', 'deep.ts'), 1_000);
    expect(sceneEngineStale(repo)).toMatch(/^preflight: .*blueprint\.js does not exist: run `pnpm --filter @keyif\/scene-engine build` first$/);
    mkdirSync(dist, { recursive: true });
    at(join(dist, 'blueprint.js'), 2_000);
    expect(sceneEngineStale(repo)).toBeNull();
    // Equal times are current; one newer file is enough, also in a folder below.
    at(join(sources, 'build.ts'), 2_000);
    expect(sceneEngineStale(repo)).toBeNull();
    at(join(sources, 'nested', 'deep.ts'), 2_001);
    expect(sceneEngineStale(repo)).toMatch(/^preflight: 1 file\(s\) under .*blueprint are newer than .*blueprint\.js \(.*deep\.ts\): run `pnpm --filter @keyif\/scene-engine build` first$/);
  });
});
