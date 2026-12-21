// S4.5 adjudication: one-off EXTRACTION of every engine x oracle pair from the regenerated S4.4 pools. Opt-in (RENODA_S4_5_EXTRACT=1) because pool
// generation takes minutes. It only RECORDS what the S4.4 engine and the frozen oracle said (the same calls as S4.4 phase C, round-2 mapping, absolute
// mode); it makes no judgement. `build-fixtures.gen.test.ts` selects the adjudication cases from this file and freezes them in `fixtures.json`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { baselineEvidenceOf, evidenceOf, verifyCandidate, type VerifyContext } from '../index';
import { BENCHMARK_V2_CONSTRAINTS } from '../../visual-composition/benchmark-v2/corpus';
import { eligible } from '../../visual-composition/benchmark-v2/oracle.testkit';
import { allPoolRuns, alternativeExpectation, engineProducts, oracleProducts } from '../../visual-composition/evaluation-v2/pools.testkit';
import { mapConstraints, VERIFY_MODE } from '../../visual-composition/evaluation-v2/mappings';

const ENABLED = process.env.RENODA_S4_5_EXTRACT === '1';
describe.skipIf(!ENABLED)('S4.5 adjudication extraction (opt-in)', () => {
  it('records every pair', () => {
    const out = process.env.RENODA_S4_5_EXTRACT_OUT ?? '/tmp/renoda-s4-5/adj-extract.json';
    const runs = allPoolRuns();
    const pools: Record<string, unknown> = {};
    const pairs: unknown[] = [];
    for (const run of runs) {
      const baseId = run.context.seed.id;
      pools[run.spec.id] = {
        baselineCandidateId: baseId, floorPolygon: run.spec.room.floorPolygon, openings: run.spec.room.openings.map((o) => ({ id: o.id, type: o.type, wallIndex: o.wallIndex, offset: o.offset, width: o.width })),
        seatIds: run.spec.facts.seatIds, deskIds: run.spec.facts.deskIds, zones: run.spec.room.zones.map((z) => ({ id: z.id, roomType: z.roomType, polygon: z.polygon })),
        itemMeta: run.spec.scene.items.map((i) => ({ id: i.id, y: i.position.y, anchor: i.anchor, parentItemId: i.parentItemId ?? null, slot: i.slot ?? null })), products: Object.fromEntries([...new Set(run.spec.scene.items.map((i) => i.productId))].map((p) => [p, { ...oracleProducts.get(p)!, anchor: engineProducts.get(p)!.anchorType }])),
      };
      for (const fx of BENCHMARK_V2_CONSTRAINTS.filter((f) => f.poolId === run.spec.id)) {
        const expectation = alternativeExpectation(run, fx);
        const constraints = mapConstraints(run.spec, fx);
        const context: VerifyContext = { room: run.spec.room, roomId: run.spec.scene.roomId, products: engineProducts, graph: run.context.graph, constraints, baseline: run.spec.scene, mode: VERIFY_MODE };
        const baselineEvidence = baselineEvidenceOf(context);
        const ectx = { room: context.room, products: context.products, graph: context.graph, constraints, baseline: context.baseline };
        for (const e of run.byId.values()) {
          const c = { id: e.candidate.id, scene: e.candidate.scene, baseRevision: fx.baseRevisionId };
          const report = verifyCandidate({ ...context, candidate: c, baselineEvidence });
          const ev = evidenceOf(ectx, e.candidate.scene);
          const labels = expectation.labels[c.id]!;
          pairs.push({
            pool: run.spec.id, fixture: fx.id, kind: fx.kind, id: c.id, isBaseline: c.id === baseId,
            poses: e.poses.map((p) => [p.id, p.productId, p.x, p.z, p.rot]),
            checks: Object.fromEntries(report.checks.map((k) => [k.id, k.outcome])), details: Object.fromEntries(report.checks.filter((k) => k.detail).map((k) => [k.id, k.detail])),
            failedItemIds: Object.fromEntries(report.checks.filter((k) => k.outcome === 'fail').map((k) => [k.id, k.itemIds])),
            evidence: { unsafe: ev.unsafe, unreachable: ev.unreachable, floorKeys: ev.floorKeys ?? null, circulationKeys: ev.circulationKeys ?? null, intrusionM2: ev.intrusionM2, unmeasured: ev.unmeasured },
            verified: report.verified, labels, oracleEligible: eligible(labels),
          });
        }
      }
    }
    const fixtures = BENCHMARK_V2_CONSTRAINTS.map((fx) => ({ id: fx.id, poolId: fx.poolId, kind: fx.kind, protectedObjectIds: fx.protectedObjectIds, movementScopeIds: fx.movementScopeIds,
      protectedRegions: fx.protectedRegions, requiredCirculationWidth: fx.requiredCirculationWidth, carried: fx.carried, mandatoryIds: fx.mandatoryIds }));
    mkdirSync(out.replace(/\/[^/]*$/, ''), { recursive: true });
    writeFileSync(out, JSON.stringify({ pools, fixtures, pairs }));
    console.log(`S4.5 EXTRACT ${pairs.length} pairs -> ${out}`);
    expect(pairs.length).toBe(1496);
  }, 1_800_000);
});
