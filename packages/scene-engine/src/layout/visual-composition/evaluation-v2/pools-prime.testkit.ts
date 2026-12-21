// S4.4 arm A' (disclosed protocol amendment): the SAME 22 scenarios and seeds, selected with `baseline: 'none'` (the seed is an ordinary candidate,
// nothing is preserved, no candidate carries isBaseline). Arm A (pools.testkit.ts, baseline: 'candidate') stays frozen as the control arm.
import { optimizeLayout } from '../../search/optimizer';
import { selectLayout } from '../../graph/select';
import type { CandidateInput } from '../../graph/types';
import { BENCHMARK_V2_POOL_SEEDS } from '../benchmark-v2/corpus';
import { evaluateComposition } from '../benchmark-v2/oracle.testkit';
import { OFFLINE_BUDGET, oracleInput, poolContext, posesOf, type PoolRun, type PoolEntryRun } from './pools.testkit';
import type { PoolSeedSpec } from '../benchmark-v2/corpus';

const q = (n: number): number => Math.round(n * 1e6) / 1e6;
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
export function runPoolPrime(spec: PoolSeedSpec): PoolRun {
  const base = poolContext(spec);
  const { isBaseline: _drop, ...rest } = base.seed as CandidateInput<null> & { isBaseline?: true };
  void _drop;
  const seed: CandidateInput<null> = { ...rest, origins: ['seed'] };
  const context = { ...base, seed, policy: { ...base.policy, baseline: 'none' as const } };
  const generated = optimizeLayout({ seed, graph: context.graph, ctx: context.ctx, policy: context.policy, budget: OFFLINE_BUDGET });
  const pool: CandidateInput<null>[] = [seed, ...generated.candidates];
  const t0 = performance.now();
  const selection = selectLayout(pool, context.graph, context.policy, context.ctx);
  const selectMs = performance.now() - t0;
  const unique = new Map(pool.map((c) => [c.id, c]));
  const byId = new Map<string, PoolEntryRun>();
  for (const ranked of selection.ranked) {
    const candidate = unique.get(ranked.id)!, key = ranked.objective.key;
    const poses = posesOf(candidate.scene);
    const composition = evaluateComposition(oracleInput(spec, poses));
    const gates = { safety: key.newHardIssues === 0 && candidate.geometric.unreachableOpeningIds.length === 0,
      intent: key.invalid === 0 && key.restrictionBreaches === 0 && key.missingRequired === 0 && key.missingOptional === 0, functional: key.floorSubjects === 0 };
    byId.set(ranked.id, { candidate, poses, composition, gates, record: { id: ranked.id, origins: candidate.origins,
      poses: poses.map((p) => `${p.id}@${round3(p.x)},${round3(p.z)},${round3(p.rot)}`), headSet: ranked.inHeadSet, nearTie: ranked.inNearTie, gates,
      composition: { issues: composition.issues, borderline: composition.borderline, excess: q(composition.excess), statuses: Object.fromEntries(composition.measures.map((m) => [m.name, m.status])) } } });
  }
  return { spec, context, pool, selection, byId, selectMs, searchEvaluations: generated.stats.evaluations };
}
let memo: PoolRun[] | undefined;
export function allPoolRunsPrime(): PoolRun[] { return memo ??= BENCHMARK_V2_POOL_SEEDS.map(runPoolPrime); }
