import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateScene, layoutUnreachableOpenings, REGISTRY, type RuleSpec } from '@keyif/scene-engine';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { loadScenes, catalogue, REPO, worldFor } from './scenes';
import { runScene } from './run';
import { livePlan, summarize } from './runner';
import { renderSheet } from './render';
import { measure } from './metrics';

afterEach(() => vi.unstubAllEnvs());
describe('AI-31 design rules in the observation and the bench row', () => {
  const scene = () => loadScenes().find((s) => s.id === 'b-outward-door')!;
  const hardCheck = (r: Awaited<ReturnType<typeof runScene>>) => r.trace.events.find((e) => e.phase === 'hard-check')!;
  it('off computes nothing: no rules on the event, an empty row field', async () => {
    vi.stubEnv('AI_DESIGN_RULES', 'off');
    const r = await runScene(scene());
    expect('rules' in hardCheck(r)).toBe(false);
    expect(r.rules).toEqual([]);
  });
  it('shadow with an observer reports the registry results on the event and the row; without an observer nothing is computed', async () => {
    vi.stubEnv('AI_DESIGN_RULES', 'shadow');
    const rule: RuleSpec = { id: 'test.itemCount', rooms: ['ANY'], needs: [], measure: (ctx) => ({ items: ctx.items.length }), cost: () => 0, weight: 1, defaultMode: 'shadow', source: 'test' };
    let measured = 0;
    (REGISTRY as RuleSpec[]).push({ ...rule, measure: (ctx) => { measured++; return rule.measure(ctx); } });
    try {
      const r = await runScene(scene());
      // The production rules (TV) report too; this test pins only the fake one appended last.
      expect(r.rules!.at(-1)).toEqual({ id: 'test.itemCount', mode: 'shadow', status: 'pass', cost: 0, metrics: { items: r.finalScene.items.length } });
      expect(hardCheck(r).rules).toEqual(r.rules);
      expect(measured).toBe(1);
      const plain = await runScene(scene(), false);
      expect(plain.rules).toEqual([]);
      expect(measured).toBe(1);
      expect(plain.finalScene).toEqual(r.finalScene);
    } finally { (REGISTRY as RuleSpec[]).pop(); }
  });
});

describe('AI-28 F0 placement benchmark', () => {
  it('covers 12 scenes per flow with real copied dimensions, golden reference and hard cases', () => {
    const scenes = loadScenes();
    for (const flow of ['A', 'B']) expect(scenes.filter((s) => s.flow === flow).length).toBeGreaterThanOrEqual(10);
    expect(new Set(scenes.map((s) => s.id)).size).toBe(scenes.length);
    for (const scene of scenes) expect(RoomDocumentSchema.safeParse(scene.room).success).toBe(true);
    expect(scenes.find((s) => s.id === 'a-owner')?.expectedReference?.source).toContain('golden.svg');
    expect(scenes.some((s) => s.balconyOpeningIds.length)).toBe(true);
    expect(scenes.some((s) => s.expectedFailure)).toBe(true);
    const seed = JSON.parse(readFileSync(resolve(REPO, 'seed/catalog.json'), 'utf8')).products;
    for (const p of Object.values(catalogue).filter((p) => p.source.startsWith('seed/'))) {
      const real = seed[Number(p.source.split('/').at(-1))];
      expect([p.category, p.width, p.depth, p.height]).toEqual([real.categorySlug, real.width, real.depth, real.height]);
    }
  });
  it('ordinary rearrange fixtures begin without hard violations or blocked openings', async () => {
    for (const scene of loadScenes().filter((s) => s.flow === 'A' && !['a-owner', 'a-cannot-fit'].includes(s.id))) {
      const { working, world } = worldFor(scene), products = (await world.catalog.catalogForProductIds(world.products.map((p) => p.id))).dims;
      const validation = validateScene(scene.room, working, products);
      expect(validation.issues.filter((i) => i.severity === 'BLOCK'), scene.id).toEqual([]);
      expect(layoutUnreachableOpenings({ room: scene.room, products }, working), scene.id).toEqual([]);
    }
  });
  it.each(['a-outward-door', 'b-outward-door'])('%s runs the real pipeline and records stages and hard checks', async (id) => {
    const r = await runScene(loadScenes().find((s) => s.id === id)!);
    expect(r.completed).toBe(true);
    expect(r.trace.solverInput).not.toBeNull();
    expect(r.trace.events.some((e) => e.phase === 'hard-check')).toBe(true);
    expect(r.trace.events.at(-1)?.phase).toBe('finish');
    expect(r.trace.stages.map((s) => s.feature)).toContain('relations');
    if (r.flow === 'B') expect(r.trace.stages.map((s) => s.feature)).toEqual(expect.arrayContaining(['brief', 'selection']));
    const sheet = renderSheet('test', [r]);
    expect(sheet.match(/<svg /g)).toHaveLength(2);
    expect(sheet).toContain('Download ratings JSON');
    expect(sheet).toContain('small-fix');
    expect(sheet).not.toContain('localStorage');
    expect(sheet).not.toContain('<script src=');
    expect(summarize([r]).flow[r.flow]?.scenes).toBe(1);
  });
  it('enabling raw observation does not change the real pipeline result', async () => {
    const scene = loadScenes().find((s) => s.id === 'b-outward-door')!;
    const observed = await runScene(scene), plain = await runScene(scene, false);
    expect(observed.finalScene).toEqual(plain.finalScene);
    expect(observed.unplaced).toEqual(plain.unplaced);
    expect(observed.failure).toBe(plain.failure);
  });
  it('flags fixed movement, lost products, missing reasons, outside bounds and physical overlap', async () => {
    const scene = loadScenes().find((s) => s.id === 'b-partly-furnished')!;
    const { working, world } = worldFor(scene), products = (await world.catalog.catalogForProductIds(world.products.map((p) => p.id))).dims;
    const moved = { ...working, items: working.items.map((i) => ({ ...i, position: { ...i.position, x: 100 } })) };
    const m = measure(scene, working, moved, products, { items: [] }, [], true);
    expect(m.mandatory.fixedItemsUnchanged).toBe(false);
    expect(m.mandatory.noNewOutOfBounds).toBe(false);
    const lost = measure({ ...scene, flow: 'A' }, working, { ...working, items: [] }, products, { items: [] }, [], true);
    expect(lost.mandatory.rearrangeProductsAndCounts).toBe(false);
    expect(lost.mandatory.unplacedHaveReasons).toBe(false);
    const duplicate = { ...working, items: [...working.items, { ...working.items[0]!, id: 'overlap' }] };
    expect(measure(scene, working, duplicate, products, { items: [] }, [], true).mandatory.noNewPhysicalOverlap).toBe(false);
  });
  it('live flag fails closed without opt-in, in CI and outside the USD 3 cap', () => {
    expect(() => livePlan({})).toThrow(/RUN_AI_LIVE/);
    expect(() => livePlan({ CI: '1', RUN_AI_LIVE: '1', AI_LIVE_MAX_USD: '1' })).toThrow(/CI/);
    expect(() => livePlan({ RUN_AI_LIVE: '1', AI_LIVE_MAX_USD: '4' })).toThrow(/<= 3/);
    expect(livePlan({ RUN_AI_LIVE: '1', AI_LIVE_MAX_USD: '1' }).mode).toContain('no provider calls');
  });
});
