import recovered from './capture-rug.json';
import { createRuleCaches, evaluateRules } from '@keyif/scene-engine';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runScene } from './run';
import { catalogue, loadHeldoutScenes, loadScenes, type BenchScene } from './scenes';

/*
 * AI-31 C1 / C2b / C6 on the bench (spec docs/tasks/ai/AI-31-C-rules-spec.md, Part 1):
 *  C6   the glare explain text advises a blind or curtain from 20 %
 *  C2b  `seating.rugCoversSeats` reports the rug against the front legs of the final scene (report only)
 *  C1   `seating.orphanCoffee`: s31-3's coffee table goes between the TV and the dining table when the rule is active
 */
afterEach(() => { vi.unstubAllEnvs(); });
// Frozen ai31-c2-on/fixtures.json input: enumeration of a local directory is not a fixture identity.
const recoveredScene = { ...recovered.scene, room: RoomDocumentSchema.parse(recovered.scene.room) } as BenchScene;
const scenes = (): BenchScene[] => [...loadScenes(), ...loadHeldoutScenes()];
type Row = Awaited<ReturnType<typeof runScene>>;
async function arm(id: string, env: Record<string, string>, edit: (scene: BenchScene) => BenchScene = (scene) => scene): Promise<Row> {
  vi.unstubAllEnvs();
  for (const k of ['AI_SEATING_GROUPS', 'AI_DESIGN_RULES', 'AI_DESIGN_RULES_OVERRIDES']) vi.stubEnv(k, '');
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  if (id !== recovered.scene.id) return runScene(edit(scenes().find(s => s.id === id)!), true);
  const previous = new Map(Object.keys(recovered.products).map(key => [key, catalogue[key]]));
  try {
    Object.assign(catalogue, recovered.products);
    return await runScene(edit(recoveredScene), true);
  } finally {
    for (const [key, product] of previous) {
      if (product) catalogue[key] = product;
      else delete catalogue[key];
    }
  }
}
/**
 * s31-3 without its sofa: the orphan-coffee situation (a coffee table and no seat to serve) made explicit. Until 2026-11-29 the bench
 * lost the sofa of s31-3 by accident (imported capture products crowded it out of the candidate list), and this test relied on it.
 */
const withoutSofa = (scene: BenchScene): BenchScene => ({ ...scene, items: scene.items.filter((i) => catalogue[i.productKey]?.category !== 'kanepe') });
const SHADOW = { AI_SEATING_GROUPS: '1', AI_DESIGN_RULES: 'shadow' }, ACTIVE = { AI_SEATING_GROUPS: '1', AI_DESIGN_RULES: 'active' };
const COFFEE_ON = { ...ACTIVE, AI_DESIGN_RULES_OVERRIDES: 'seating.orphanCoffee:active' };
const poses = (r: Row) => JSON.stringify(r.finalScene.items.map((i) => [i.id, i.productId, i.position, i.rotationY]));
const rule = (r: Row, id: string) => r.rules.find((x) => x.id === id);
const bySlug = (r: Row, slug: string) => { const p = new Map(r.products); return r.finalScene.items.filter((i) => p.get(i.productId)?.categorySlug === slug); };

describe('AI-31 C1 orphan coffee table on s31-3', () => {
  it('active: the coffee table stands on the TV axis between the unit and the dining table, and the mandatory checks pass', async () => {
    const r = await arm('s31-3', COFFEE_ON, withoutSofa);
    expect(r.measurements.passed).toBe(true);
    const unit = bySlug(r, 'tv-unitesi')[0]!, coffee = bySlug(r, 'sehpa')[0]!, table = bySlug(r, 'yemek-masasi')[0]!;
    expect(Math.abs(coffee.position.x - unit.position.x)).toBeLessThanOrEqual(0.3);
    expect(coffee.position.z).toBeGreaterThan(unit.position.z + 0.21);
    expect(coffee.position.z).toBeLessThan(table.position.z - 0.8); // table half length 0.8 turned along z
    expect(rule(r, 'seating.orphanCoffee')).toMatchObject({ mode: 'active', status: 'pass', cost: 0 });
    expect((r.seating as { orphanCoffee?: unknown }).orphanCoffee).toMatchObject({ moved: true });
  });
  it('active by default (owner rating 2026-11-25): the global active flag alone moves the coffee table like the override', async () => {
    expect(poses(await arm('s31-3', ACTIVE, withoutSofa))).toBe(poses(await arm('s31-3', COFFEE_ON, withoutSofa)));
  });
  it('shadow (global shadow, or the rule overridden to shadow): the placement is the flag-only run and the rule reports a penalty', async () => {
    // the baseline keeps the same dining rules (servingPath moves the table under ACTIVE), only the coffee pass is off
    const flagOnly = await arm('s31-3', { AI_SEATING_GROUPS: '1' }, withoutSofa), activeNoCoffee = await arm('s31-3', { ...ACTIVE, AI_DESIGN_RULES_OVERRIDES: 'seating.orphanCoffee:off' }, withoutSofa);
    for (const [env, plain] of [[SHADOW, flagOnly], [{ ...ACTIVE, AI_DESIGN_RULES_OVERRIDES: 'seating.orphanCoffee:shadow' }, activeNoCoffee], [{ ...SHADOW, AI_DESIGN_RULES_OVERRIDES: 'seating.orphanCoffee:shadow' }, flagOnly]] as const) {
      const r = await arm('s31-3', env, withoutSofa);
      expect(poses(r)).toBe(poses(plain));
      expect(rule(r, 'seating.orphanCoffee')).toMatchObject({ mode: 'shadow', status: 'penalty' });
      expect((r.seating as { orphanCoffee?: unknown }).orphanCoffee).toBeUndefined();
    }
  });
  it('a bedroom or office context keeps the pass out even when the rule is active', async () => {
    const scene = scenes().find((s) => s.id === 's31-3')!;
    for (const roomType of ['BEDROOM', 'OFFICE'] as const) {
      // the baseline is the same room type with the pass off: the dining rules depend on the room type too
      vi.unstubAllEnvs();
      for (const [k, v] of Object.entries({ ...ACTIVE, AI_DESIGN_RULES_OVERRIDES: 'seating.orphanCoffee:off' })) vi.stubEnv(k, v);
      const plain = await runScene({ ...scene, context: { ...scene.context!, roomType } }, true);
      vi.unstubAllEnvs();
      for (const [k, v] of Object.entries(COFFEE_ON)) vi.stubEnv(k, v);
      const r = await runScene({ ...scene, context: { ...scene.context!, roomType } }, true);
      expect(poses(r), roomType).toBe(poses(plain));
      expect(rule(r, 'seating.orphanCoffee'), roomType).toBeUndefined();
    }
  });
  it('flag off: the proposal is unchanged whatever the rule override says', async () => {
    const a = await arm('s31-3', {}), b = await arm('s31-3', { AI_DESIGN_RULES: 'active', AI_DESIGN_RULES_OVERRIDES: 'seating.orphanCoffee:active' });
    expect(poses(b)).toBe(poses(a));
    expect(b.seating).toBeUndefined();
  });
});

describe('AI-31 C2b rugCoversSeats and C6 glare advice on the bench', () => {
  it('a-capture-1 reports a rug about 0.2 m short and an advised size (report only: placement equals the run with the rule off)', async () => {
    const r = await arm('a-capture-1', ACTIVE), off = await arm('a-capture-1', { ...ACTIVE, AI_DESIGN_RULES_OVERRIDES: 'seating.rugCoversSeats:off' });
    // Re-solving the room can legitimately change the seat span. The 20.5 cm archived
    // measurement belongs to the archived FINAL poses. Also test today's whole pipeline below.
    const scene = SceneDocumentSchema.parse(recovered.finalScene);
    const m = evaluateRules({ input: { room: recoveredScene.room, scene, products: new Map(r.products),
      requests: [], fixtures: new Map(), relations: { items: [] } }, items: scene.items, caches: createRuleCaches() },
      { 'seating.rugCoversSeats': 'shadow' }).find(x => x.id === 'seating.rugCoversSeats')!;
    expect(rule(r, 'seating.rugCoversSeats')?.mode).toBe('shadow');
    expect(m.mode).toBe('shadow');
    expect(m.status).toBe('penalty');
    expect(m.metrics.rugUndersizeM).toBeGreaterThanOrEqual(0.15); expect(m.metrics.rugUndersizeM).toBeLessThanOrEqual(0.3);
    // only the short axis (1.53 m against the 1.74 m leg span) grows: the 2.44 m axis fits and stays
    expect(m.metrics.advisedLongM).toBeCloseTo(m.metrics.rugLongM!, 3);
    expect(m.metrics.advisedShortM).toBeGreaterThan(m.metrics.rugShortM!);
    expect(m.explain).toMatch(/^The rug is small for this group; a rug of about \d\.\d x \d\.\d m would carry all front legs\.$/);
    expect(rule(off, 'seating.rugCoversSeats')).toBeUndefined();
    expect(poses(r)).toBe(poses(off));
  });
  it('h31-3 (54 % glare) carries the curtain advice; a scene without glare does not', async () => {
    const glare = rule(await arm('h31-3', ACTIVE), 'tv.screenGlare')!;
    expect(glare.metrics.hitFraction).toBeGreaterThan(0.2);
    expect(glare.explain).toMatch(/A blind or curtain on the window is advised\.$/);
    const none = rule(await arm('s31-2', ACTIVE), 'tv.screenGlare');
    if (none?.status === 'pass') expect(none.explain).not.toMatch(/blind or curtain/);
  });
});
