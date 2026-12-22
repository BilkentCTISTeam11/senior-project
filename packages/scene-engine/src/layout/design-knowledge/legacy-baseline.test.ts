import { expect, it } from 'vitest';
import { evaluateRelationGraph } from '../graph/evaluate';
import { hashOf } from '../graph/hash';
import { prepareObjective, layoutObjectiveOf } from '../graph/objective';
import { ALL_SCENARIOS } from '../graph/objective.scenes.fixture';

function fingerprints() {
  return Object.fromEntries(Object.entries(ALL_SCENARIOS).map(([key, build]) => {
    const { graph, policy, ctx, c } = build();
    const candidates = Object.values(c);
    const prepared = prepareObjective(graph, policy, ctx, candidates);
    return [key, hashOf(candidates.map((candidate) => ({
      edges: evaluateRelationGraph(graph, candidate.scene, { ...ctx, mode: policy.mode, geometric: candidate.geometric }),
      objective: layoutObjectiveOf(graph, candidate, prepared),
    })))];
  }));
}

it('preserves default graph and global objective results on existing frozen scenarios', () => {
  expect(fingerprints()).toEqual({
    bedroomScene: '7c823152',
    concaveScene: '1cf5e930',
    exact7Bad: '64483fdb',
    exact7Floor: '8c98c6e7',
    exact7Good: 'bf1e54b6',
    living: '29fe1b54',
    lockedScene: 'f2435d8f',
    missingScene: '2861c3e7',
    multipleSeating: '7ef34d5f',
    multipleTables: 'c35f90b6',
    studyScene: 'f953434a',
    targetedScene: '7a9e2558',
    tvLarge: 'ebfd7b0d',
    tvReading: '8072fd6b',
    tvSmall: 'bb928725',
    twoFocalsNew: 'fba67851',
    unknownScene: '765cfa75',
    unplaceableScene: 'a8db45c3',
  });
});
