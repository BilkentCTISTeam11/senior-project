// S4.4 round-3 ADDITIVE amendment (frozen before any run on the fix commit): map the oracle's authored carried pairs (rug carries coffee) into the
// trusted CandidateConstraints.carried field. Round-2 mapping (mappings.ts) and its pins are unchanged; the headline unsafe count stays under the original mapping.
import type { PoolSeedSpec, ConstraintFixture } from '../benchmark-v2/corpus';
import type { CandidateConstraints } from '../../alternatives';
import { mapConstraints } from './mappings';

export function mapConstraintsWithCarried(seed: PoolSeedSpec, fx: ConstraintFixture): CandidateConstraints {
  const base = mapConstraints(seed, fx);
  return fx.carried.length ? { ...base, carried: fx.carried.map((c) => ({ hostId: c.parent, childId: c.child })) } : base;
}
