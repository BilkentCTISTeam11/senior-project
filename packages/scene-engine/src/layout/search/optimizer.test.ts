import { describe, expect, it } from 'vitest';
import { validateScene } from '../../validation';
import { exact7Bad, exact7Floor, lockedScene, missingScene, multipleSeating, multipleTables, studyScene, targetedScene, tvReading, unknownScene, unplaceableScene, type Scenario } from '../graph/objective.scenes.fixture';
import { selectLayout, candidateIdOf } from '../graph/select';
import { pointInPolygon } from '../../polygon';
import { optimizeLayout, type SearchBudget } from './optimizer';
import { zonePlans } from './zones';

function request(s: Scenario, name = 'baseline', budget?: Partial<SearchBudget>) {
  const c = s.c[name]!;
  return { seed: { ...c, id: candidateIdOf(c.scene), payload: null }, graph: s.graph, ctx:s.ctx, policy:s.policy, budget };
}

describe('bounded hierarchical search', () => {
  it.each([
    [exact7Bad, 'baseline'], [exact7Floor,'baseline'], [multipleTables,'oneBadEach'], [multipleSeating,'turned'],
    [tvReading,'berjerTurned'], [studyScene,'chairAway'], [lockedScene,'baseline'], [targetedScene,'baseline'],
    [unknownScene,'baseline'], [missingScene,'noCoffee'], [unplaceableScene,'a'],
  ] as const)('preserves inventory, geometry, scope and fixed assignment in %p', (fixture, name) => {
    const s = fixture(), r = request(s,name), graphData = JSON.stringify(r.graph);
    const out = optimizeLayout(r);
    expect(out.stats.graphHash).toBe(r.graph.hash);
    expect(JSON.stringify(r.graph)).toBe(graphData);
    for (const c of out.candidates) {
      expect(c.scene.items.map(i => i.id).sort()).toEqual(r.seed.scene.items.map(i => i.id).sort());
      const fixed = r.seed.scene.items.filter(i => !s.policy.scope.has(i.id) || s.policy.locked.has(i.id));
      for (const i of fixed) expect(c.scene.items.find(v => v.id === i.id)).toEqual(i);
      if (s.policy.scopeMode === 'full') {
        expect(validateScene(s.room,c.scene,s.ctx.products).issues.filter(i => i.severity === 'BLOCK')).toEqual([]);
        expect(c.geometric.unreachableOpeningIds).toEqual([]);
      }
    }
    expect(out.stats.evaluations).toBeLessThanOrEqual(36);
    expect(out.stats.expansions).toBeLessThanOrEqual(144);
    const plans = zonePlans(r.seed.scene,r.graph,r.ctx,r.policy,3);
    for (const plan of plans.slice(1)) for (const group of plan.groups) expect(pointInPolygon(group.centre,s.room.floorPolygon)).toBe(true);
  });

  it('repeats a candidate pool under operation budgets and preserves a floor-passing start', () => {
    const s = exact7Floor(), r = request(s);
    const a = optimizeLayout(r), b = optimizeLayout(r);
    expect(a.candidates.map(c => c.id)).toEqual(b.candidates.map(c => c.id));
    const best = selectLayout([r.seed,...a.candidates],s.graph,s.policy,s.ctx);
    expect(best.winner.id).toBe(r.seed.id);
  });

  it('generates a compliant study-chair facing direction from a reversed chair', () => {
    const s = studyScene(), r = request(s,'chairAway');
    const out = optimizeLayout(r);
    const cosine = (scene: typeof r.seed.scene) => {
      const chair = scene.items.find(i => i.id === 'deskChair')!, desk = scene.items.find(i => i.id === 'desk')!;
      const dx = desk.position.x-chair.position.x, dz = desk.position.z-chair.position.z;
      return (dx*Math.sin(chair.rotationY) + dz*Math.cos(chair.rotationY)) / Math.hypot(dx,dz);
    };
    expect(cosine(r.seed.scene)).toBeLessThan(0);
    expect(out.candidates.some(c => cosine(c.scene) > 0.9)).toBe(true);
  });

  it('recovers an actual missing requested instance and removes its unplaced entry only after validation', () => {
    const s = missingScene(), r = request(s,'noCoffee');
    const coffee = s.c.full!.scene.items.find(i => i.id === 'coffee')!;
    const out = optimizeLayout({ ...r, inventory:[coffee] });
    const recovered = out.candidates.find(c => c.scene.items.some(i => i.id === 'coffee'));
    expect(recovered).toBeDefined();
    expect(recovered!.unplaced).toEqual([]);
    expect(recovered!.geometric.validation.issues.some(i => i.severity === 'BLOCK')).toBe(false);
  });
  it('honours expired deadlines and zero evaluation budgets', () => {
    const r = request(exact7Bad());
    expect(optimizeLayout({ ...r,deadlineMs:0 })).toMatchObject({ candidates:[],stats:{evaluations:0,exhausted:['deadline']} });
    expect(optimizeLayout({ ...r,budget:{maxEvaluations:0} }).candidates).toEqual([]);
  });
});
