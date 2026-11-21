import { describe, expect, it } from 'vitest';
import { homePlan } from './homePlan';
import { homePlanDrawing } from './planDrawing';
import { box, LEVELS4, makeSpace } from './__fixtures__/homeCorpus';
import type { DollhouseInput } from './homeDollhouse';

/**
 * Review 2 (minor): the drawing (and so the DXF) must derive its voids like the plan and the area table: through `homeSpaceVoids`,
 * which gives a room without a usable ceiling height a placeholder instead of dropping it from the derivation.
 */
describe('planDrawing derives the voids like homePlan', () => {
  it('an upper room without a ceiling height still gets its gallery cut: the same voids as the plan', () => {
    const u = makeSpace({ id: 'U', level: 'L1', poly: box(-2.6, 0, 5, 4), rot: 0 });
    const upper = { ...u, room: { ...u.room, ceilingHeight: undefined as unknown as number } };
    const input = {
      levels: LEVELS4.slice(0, 2),
      connections: [],
      spaces: [makeSpace({ id: 'R', level: 'L0', poly: box(0, 0, 6, 4), height: 5.6, rot: 0 }), upper],
    } as DollhouseInput;
    const planVoids = homePlan(input, 'L1').voids;
    expect(planVoids.length).toBeGreaterThan(0);
    const labels = homePlanDrawing(input, 'L1').entities.filter((e) => e.kind === 'text' && e.text === 'BOŞLUK');
    expect(labels.length).toBe(planVoids.length);
  });
});
