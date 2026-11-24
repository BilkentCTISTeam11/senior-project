import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { doorSwingPolygon, convexPolygonsOverlap, footprintCorners, footprintOf } from '@keyif/scene-engine';
import { runScene } from './run';
import { loadHeldoutScenes, loadScenes, type BenchScene } from './scenes';

/*
 * AI-31 T3b: `dining.servingPath` as an active guard on the dining bench scenes. Arms: shadow (rule reported, generator unchanged) vs
 * active (the generator adds the rule). s31-4 has no serving source, so nothing may differ.
 */
afterEach(() => { vi.unstubAllEnvs(); });
const scenes = (): BenchScene[] => [...loadScenes(), ...loadHeldoutScenes()];
const sceneOf = (id: string) => scenes().find((s) => s.id === id)!;
type Row = Awaited<ReturnType<typeof runScene>>;
async function arm(id: string, env: Record<string, string>): Promise<Row> {
  vi.unstubAllEnvs();
  for (const k of ['AI_SEATING_GROUPS', 'AI_DESIGN_RULES', 'AI_DESIGN_RULES_OVERRIDES']) vi.stubEnv(k, '');
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return runScene(sceneOf(id), true);
}
const SHADOW = { AI_SEATING_GROUPS: '1', AI_DESIGN_RULES: 'shadow' }, ACTIVE = { AI_SEATING_GROUPS: '1', AI_DESIGN_RULES: 'active' };
const poses = (r: Row) => JSON.stringify(r.finalScene.items.map((i) => [i.id, i.productId, i.position, i.rotationY]));
const serving = (r: Row) => r.rules.find((x) => x.id === 'dining.servingPath');
const tableOf = (r: Row) => r.finalScene.items.find((i) => /table/.test(i.productId))!.position;
/** Table or chairs of the final layout inside a door's swing (the arc the validator uses, enlarged like the generator's). */
function inSwing(r: Row): string[] {
  const products = new Map(r.products), polygon = r.room.floorPolygon as [number, number][], hits: string[] = [];
  for (const opening of r.room.openings.filter((o) => o.type === 'DOOR')) {
    const arc = doorSwingPolygon(polygon, opening, 16);
    if (!arc) continue;
    for (const item of r.finalScene.items as PlacedItem[]) {
      const dims = products.get(item.productId);
      if (!dims || !/yemek-masasi|sandalye/.test(dims.categorySlug ?? '')) continue;
      if (convexPolygonsOverlap(footprintCorners(footprintOf(item, dims, polygon)), arc)) hits.push(`${item.id}@${opening.id}`);
    }
  }
  return hits;
}

describe('AI-31 T3b dining servingPath on the bench', () => {
  it.each(['s31-2', 's31-3', 'h31-1', 'h31-2'])('%s: active serving cost <= shadow, nothing in a door swing, the rule runs active', async (id) => {
    const shadow = await arm(id, SHADOW), active = await arm(id, ACTIVE);
    expect(serving(shadow)?.mode).toBe('shadow');
    expect(serving(active)?.mode).toBe('active');
    expect(serving(active)!.cost).toBeLessThanOrEqual(serving(shadow)!.cost + 1e-9);
    expect(inSwing(active)).toEqual([]);
    expect(tableOf(active)).toBeDefined();
  });

  it('s31-1 has no feasible dining candidate: active and shadow leave the room as it is', async () => {
    const shadow = await arm('s31-1', SHADOW), active = await arm('s31-1', ACTIVE);
    expect(poses(active)).toBe(poses(shadow));
  });

  it('s31-4 (no serving source) is identical on and off, final layout and trace candidates', async () => {
    const shadow = await arm('s31-4', SHADOW), active = await arm('s31-4', ACTIVE);
    expect(poses(active)).toBe(poses(shadow));
    expect(JSON.stringify(active.seating)).toBe(JSON.stringify(shadow.seating));
  });

  it('shadow and off change nothing: the dining trace has no serving term, the layout equals the flag-only run', async () => {
    const plain = await arm('s31-2', { AI_SEATING_GROUPS: '1' }), shadow = await arm('s31-2', SHADOW);
    expect(poses(shadow)).toBe(poses(plain));
    expect(JSON.stringify(shadow.seating)).toBe(JSON.stringify(plain.seating));
    expect(Object.keys((shadow.seating as { candidates: { costs: object }[] }).candidates[0]!.costs)).not.toContain('servingPath');
    const active = await arm('s31-2', ACTIVE);
    expect(Object.keys((active.seating as { candidates: { costs: object }[] }).candidates[0]!.costs)).toContain('servingPath');
  });

  it('a per-rule override can keep dining.servingPath out of the generator under active', async () => {
    const off = await arm('s31-2', { ...ACTIVE, AI_DESIGN_RULES_OVERRIDES: 'dining.servingPath:shadow' });
    expect(Object.keys((off.seating as { candidates: { costs: object }[] }).candidates[0]!.costs)).not.toContain('servingPath');
  });

  it('flag matrix: AI_DESIGN_RULES=active with AI_SEATING_GROUPS off gives a byte-identical proposal', async () => {
    for (const id of ['s31-2', 's31-3', 'a-dining-office']) {
      const a = await arm(id, {}), b = await arm(id, { AI_DESIGN_RULES: 'active' });
      expect(poses(b), id).toBe(poses(a));
      expect(JSON.stringify(b.unplaced), id).toBe(JSON.stringify(a.unplaced));
      expect(b.seating, id).toBeUndefined();
    }
  });

  it('T6 glare move: s31-5 under active commits the glare move (D6 gate, option b: 60% glare is not already good); shadow keeps the TV on its wall', async () => {
    type Seating = { outcome: string; reasons: string[]; fallbackReason?: string; tvWallKept?: boolean; candidates?: { metrics: Record<string, number> }[] };
    const shadow = (await arm('s31-5', SHADOW)).seating as Seating, active = (await arm('s31-5', ACTIVE)).seating as Seating;
    expect(shadow.tvWallKept).toBe(true);
    expect(active.fallbackReason).not.toBe('TV_WALL_MOVED');
    expect(active.outcome).not.toBe('FALLBACK');
    expect(active.outcome).toBe('COMMITTED');
    expect(active.reasons).toEqual(['TV_WALL_MOVED_GLARE']);
    expect(active.tvWallKept).toBe(false);
    expect(active.candidates?.[0]?.metrics.tvWallMoved).toBe(1);
  });
  it('seating keep-input (owner 2026-11-24): h31-3 keeps its input group instead of shipping an unapproved solver layout', async () => {
    type Seating = { outcome: string; notes?: string[]; committedRank?: number };
    const r = await arm('h31-3', ACTIVE), seating = r.seating as Seating;
    expect(seating).toMatchObject({ outcome: 'COMMITTED', committedRank: 0 });
    expect(seating.notes).toContain('INPUT_KEPT');
    const input = new Map(r.inputScene.items.map((i) => [i.id, i.position]));
    for (const i of r.finalScene.items) if (input.has(i.id)) { expect(i.position.x).toBeCloseTo(input.get(i.id)!.x, 2); expect(i.position.z).toBeCloseTo(input.get(i.id)!.z, 2); }
    expect(r.measurements.passed).toBe(true);
  });
});
