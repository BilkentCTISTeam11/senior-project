import { describe, expect, it } from 'vitest';
import type { LayoutRelation } from '../relations';
import { optimizeLayout } from '../search/optimizer';
import { evaluateDestination, destinationGap } from './intent';
import { candidate, placeItem, scenario } from './objective.scenes.fixture';
import { selectLayout } from './select';
import { item, room, scene } from './testKit';
import type { ObjectiveContext } from './types';

const office = room(6, 5);
const layoutOf = (category: string) => [
  item('moved', category, 2.4, 2.75, 0),
  item('reference', 'shelf', 4.75, 2.75, 0),
  item('other', 'sofa', 0.9, 2.75, 0),
];

function setup(category: string, r: Omit<LayoutRelation, 'item'>) {
  const start = layoutOf(category);
  const facts = scenario('targeted destination', start, { room: office, required: ['moved'],
    policy: { mode: 'targeted', scope: ['moved'], targeted: ['moved'], referenceId: 'reference', locked: ['other', 'reference'] } });
  const ctx: ObjectiveContext = { ...facts.ctx, targetRelations: [{ item: 'moved', ...r }],
    targetZones: [{ id: 'dest', polygon: [[2.3, 1.75], [2.7, 1.75], [2.7, 3.75], [2.3, 3.75]] }] };
  return { ...facts, ctx, start };
}

describe('targeted destination semantics', () => {
  it.each([
    { category: 'coffee', kind: 'closer', x: 2.45, wrongX: 2.35 },
    { category: 'deskChair', kind: 'farther', x: 2.35, wrongX: 2.45 },
  ] as const)('compares $kind against the starting footprint gap for $category', ({ category, kind, x, wrongX }) => {
    const s = setup(category, { destination: [{ kind, referenceId: 'reference' }] });
    expect(evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', x, 2.75)), 'moved', 'reference').status).toBe('satisfied');
    expect(evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', wrongX, 2.75)), 'moved', 'reference').status).toBe('unmet');
  });

  it('measures a 10 cm translation from baseline and requires the requested direction', () => {
    const s = setup('desk', { destination: [{ kind: 'displacement', referenceId: 'reference', direction: 'toward', distanceM: 0.10 }] });
    const at = (x: number, z: number) => evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', x, z)), 'moved').status;
    expect(at(2.5, 2.75)).toBe('satisfied');
    expect(at(2.45, 2.75)).toBe('partial');
    expect(at(2.3, 2.75)).toBe('unmet');
    expect(at(2.4, 2.85)).toBe('unmet');
  });

  it('uses an absolute footprint gap for a specified distance, independently of proximity', () => {
    const baseline = setup('table', {});
    const gap = destinationGap(baseline.ctx, baseline.ctx.baseline, baseline.start[0]!, baseline.start[1]!)!;
    const s = setup('table', { destination: [{ kind: 'distance', referenceId: 'reference', distanceM: gap - 0.1 }] });
    expect(evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', 2.5, 2.75)), 'moved', 'reference').status).toBe('satisfied');
    expect(evaluateDestination(s.ctx, s.ctx.baseline, 'moved', 'reference').status).toBe('unmet');
  });

  it('evaluates between along both references and rejects off-axis points', () => {
    const s = setup('berjer', { destination: [{ kind: 'between', referenceId: 'reference', otherReferenceId: 'other' }] });
    expect(evaluateDestination(s.ctx, s.ctx.baseline, 'moved').status).toBe('satisfied');
    expect(evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', 2.4, 3.1)), 'moved').status).toBe('unmet');
  });

  it('distinguishes zone centering from zone membership and reports a missing zone', () => {
    const s = setup('desk', { centeredOn: { type: 'zone', zoneId: 'dest' }, zone: 'dest' });
    expect(evaluateDestination(s.ctx, s.ctx.baseline, 'moved').status).toBe('unmet');
    expect(evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', 2.5, 2.75)), 'moved').status).toBe('satisfied');
    expect(evaluateDestination({ ...s.ctx, targetZones: [] }, s.ctx.baseline, 'moved')).toEqual({
      status: 'unsupported', unsupportedPredicates: ['centeredOn'],
    });
  });

  it('distinguishes a distance beyond the room diagonal from a searched but unmet destination', () => {
    const s = setup('deskChair', { destination: [{ kind: 'distance', referenceId: 'reference', distanceM: 12 }] });
    expect(evaluateDestination(s.ctx, s.ctx.baseline, 'moved').status).toBe('infeasible');
  });

  it('selects a directed 10 cm move over the baseline and preserves both locked references', () => {
    const s = setup('deskChair', { destination: [{ kind: 'displacement', distanceM: 0.10, referenceId: 'reference', direction: 'toward' }] });
    const seed = { ...candidate('baseline', s.start, s.room, { baseline: true }), payload: null };
    const result = optimizeLayout({ seed, graph: s.graph, ctx: s.ctx, policy: s.policy });
    const chosen = selectLayout([seed, ...result.candidates], s.graph, s.policy, s.ctx).winner;
    expect(chosen.objective.breakdown.completeness.targetStatus).toBe('satisfied');
    expect(chosen.scene.items.find(x => x.id === 'moved')?.position.x).toBeCloseTo(2.5);
    expect(chosen.scene.items.filter(x => x.id !== 'moved')).toEqual(s.start.slice(1));
    expect(chosen.geometric.unreachableOpeningIds).toEqual([]);
    expect(chosen.objective.key.newHardIssues).toBe(0);
  });
});
