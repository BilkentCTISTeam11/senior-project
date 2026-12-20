import { afterAll, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { evaluateLayoutQuality } from '@keyif/scene-engine';
import { livingFloorCheck } from '../../src/ai/propose/living-guard';
import { captureSafe } from '../../src/ai/propose/proposal-trace';
import {
  BAD_AS_SENT, BAD_CLEAN, BAD_START, GOOD_AS_SENT, GOOD_CLEAN, GOOD_START, GOOD_START_FLOOR, gateOf, metricsOf, movementOf, parseRaw, runCase, shadowEntries, tracedGate, tracedGraph, tracedScore,
  type FlagState, type LayoutTrace, type Metrics, type Run, type Script,
} from './exact-scenario-7';

/*
 * The exact scenario of the owner's request "Arrange the furniture in this room logically.": ONE dining table, FOUR dining chairs, one sofa,
 * one TV unit and one TV on the unit (8 pieces; the "7 items" of the brief count one piece fewer than its own list), NO coffee table, NO rug, in
 * the 5.0 x 6.5 m room of tv-dining-rearrange.spec.ts. Chat rearrange = PLACE_ONLY, allowMoveManual, no pins, no move targets. The relations
 * model is scripted from the real captures 013a8fe8 (good start) and 0a300935 (bad start), "as sent" (the sofa as two objects, `facing` glued
 * into a zone string) and "clean" (one object per item). The REAL pipeline, tolerant parser and engine run offline, with the code defaults
 * ("off": no AI_SEATING_GROUPS / AI_DESIGN_RULES) and with the AI-29/31 flags ("on"), both in this one file.
 *
 * Three groups of tests per case: HARD SAFETY (nothing lost, no BLOCK, no overlap, openings reachable; must always pass), DESIGNER CHECKS (the
 * interior-designer rules; `it.fails` only where a measured gap exists TODAY, with the numbers in KNOWN_GAPS), and a parser block that records
 * which fields of the sofa survive the raw answers. A known gap that starts to pass makes its `it.fails` red: flip it to a plain `it` then.
 * With EXACT7_METRICS_FILE=<path> every measurement (start and final, all cases) is written there as JSON.
 */
const metrics: Record<string, unknown> = {};
const runs = new Map<string, Promise<Run>>();
interface Case { start: 'good' | 'bad' | 'floor'; relations: 'as-sent' | 'clean'; flags: FlagState }
const startOf = { good: GOOD_START, bad: BAD_START, floor: GOOD_START_FLOOR };
// The floor-passing good start (AI-33 Phase 2) is answered by the same scripted model as the good start.
const scriptOf: Record<string, Script> = { 'good|as-sent': GOOD_AS_SENT, 'good|clean': GOOD_CLEAN, 'bad|as-sent': BAD_AS_SENT, 'bad|clean': BAD_CLEAN, 'floor|as-sent': GOOD_AS_SENT, 'floor|clean': GOOD_CLEAN };
const keyOf = (c: Case) => `${c.start}|${c.relations}|flags-${c.flags}`;
async function run(c: Case): Promise<{ r: Run; m: Metrics }> {
  const key = keyOf(c);
  if (!runs.has(key)) {
    runs.set(key, runCase(`ex7-${c.start}`, startOf[c.start](), scriptOf[`${c.start}|${c.relations}`]!, c.flags).then((r) => {
      const m = metricsOf(r);
      metrics[key] = {
        start: metricsOf(r, 'start'), final: m, relationsSent: r.sent,
        relationsDiagnostics: r.stages.filter((s) => s.feature === 'relations').map((s) => ({ index: s.index, ...s.diagnostics })),
        seating: (r.events.find((e) => e.phase === 'seating')?.seating as { outcome?: string; group?: string; notes?: string[] } | undefined) ?? null,
        // AI-32 Phase 1: the functional quality gate on the start and final scene (bench-side, any flags), what the pipeline traced, the warnings.
        gate: { start: gateOf(r, 'start'), final: gateOf(r), traced: tracedGate(r), shadow: shadowEntries(r), warnings: r.warnings },
      };
      return r;
    }));
  }
  const r = await runs.get(key)!;
  return { r, m: (metrics[key] as { final: Metrics }).final };
}

/**
 * Designer checks that fail TODAY, measured on this tree (2026-12-01), per case key and check name. Numbers are the measured values; the
 * thresholds are never relaxed. Filled from the first measured run (see baseline.md).
 */
const GOOD_OFF = {
  // Flags unset = greedy L1 only. It throws the settled good start away: TV unit on the WEST wall, sofa (2.3, 3.05) facing it, the dining group
  // pushed to the east wall (table (3.88, 3.13)). Sofa 1.47 m from the TV, 0.24 m from the nearest dining piece, every chair 0.24-0.26 m from a wall.
  'sofa front to TV is 1.5-3.5 m': 'sofa front to TV 1.4675 m (limit 1.5)',
  'every chair has >= 0.6 m pull-out clearance behind it': 'pull-out 0.26 / 0.24 / 0.26 / 0.24 m (limit 0.6)',
  'living and dining footprints keep >= 0.9 m': 'living-dining gap 0.2421 m (limit 0.9)',
};
const BAD_OFF = {
  // Flags unset: the sofa faces the TV 2.05 m away with a clear line, but the living and dining footprints are 3 mm short of the 0.9 m limit.
  'living and dining footprints keep >= 0.9 m': 'living-dining gap 0.8966 m (limit 0.9)',
};
const KNOWN_GAPS: Record<string, Record<string, string>> = {
  'good|as-sent|flags-off': GOOD_OFF, 'good|clean|flags-off': GOOD_OFF, 'bad|as-sent|flags-off': BAD_OFF, 'bad|clean|flags-off': BAD_OFF,
};

const CHECKS: { name: string; ok: (m: Metrics) => boolean; show: (m: Metrics) => string }[] = [
  { name: 'sofa faces the TV within 30 deg', ok: (m) => m.sofaFacingErrorToTvDeg !== null && m.sofaFacingErrorToTvDeg <= 30, show: (m) => `${m.sofaFacingErrorToTvDeg} deg` },
  { name: 'sofa front to TV is 1.5-3.5 m', ok: (m) => m.sofaFrontToTvM !== null && m.sofaFrontToTvM >= 1.5 - 1e-6 && m.sofaFrontToTvM <= 3.5 + 1e-6, show: (m) => `${m.sofaFrontToTvM} m` },
  { name: 'sofa -> TV sight line is clear of dining furniture', ok: (m) => m.sightLineClear === true, show: (m) => `blockers=[${m.sightBlockers}]` },
  { name: 'TV stands on its unit (parent, SURFACE, y = unit height)', ok: (m) => m.tvParentIsUnit === true && m.tvAnchor === 'SURFACE' && m.tvY !== null && Math.abs(m.tvY - 0.58) <= 0.02 && (m.tvCentreOffsetM ?? 9) <= 0.35,
    show: (m) => `parent=${m.tvParentIsUnit} anchor=${m.tvAnchor} y=${m.tvY} offset=${m.tvCentreOffsetM}` },
  { name: 'every chair faces the table within 30 deg', ok: (m) => m.chairs.length === 4 && m.chairs.every((c) => c.facingErrorToTableDeg <= 30), show: (m) => m.chairs.map((c) => c.facingErrorToTableDeg).join('/') + ' deg' },
  { name: 'every chair sits within 0.35 m of the table edge', ok: (m) => m.chairs.length === 4 && m.chairs.every((c) => c.gapToTableEdgeM <= 0.35 + 1e-6), show: (m) => m.chairs.map((c) => c.gapToTableEdgeM).join('/') + ' m' },
  { name: 'every chair has >= 0.6 m pull-out clearance behind it', ok: (m) => m.chairs.length === 4 && m.chairs.every((c) => c.pullOutBehindM >= 0.6 - 1e-6), show: (m) => m.chairs.map((c) => c.pullOutBehindM).join('/') + ' m' },
  { name: 'living and dining footprints keep >= 0.9 m', ok: (m) => m.minLivingDiningGapM !== null && m.minLivingDiningGapM >= 0.9 - 1e-6, show: (m) => `${m.minLivingDiningGapM} m` },
];

const cases: Case[] = (['good', 'bad'] as const).flatMap((start) => (['as-sent', 'clean'] as const).flatMap((relations) => (['on', 'off'] as const).map((flags) => ({ start, relations, flags }))));

describe.each(cases)('exact 7-piece scenario: $start start, relations $relations, flags $flags', (c) => {
  const key = keyOf(c);
  describe('hard safety', () => {
    it('every piece of the start is kept and all 8 are placed, nothing unplaced', async () => {
      const { r, m } = await run(c);
      expect(r.failure).toBeNull();
      expect(m.lost).toEqual([]);
      expect(m.placed).toBe(8);
      expect(m.unplacedCount).toBe(0);
    });
    it('no BLOCK issue and no overlap (ITEM_OVERLAP) in the final scene', async () => {
      const { m } = await run(c);
      expect(m.blockIssues, m.issues.join(' ')).toEqual([]);
      expect(m.overlapIssues, m.issues.join(' ')).toEqual([]);
      expect(m.mandatory.noNewHardViolation && m.mandatory.noNewPhysicalOverlap && m.mandatory.noNewOutOfBounds).toBe(true);
    });
    it('every opening stays reachable', async () => {
      const { m } = await run(c);
      expect(m.inaccessibleOpeningIds).toEqual([]);
      expect(m.openingAccess).toBe(true);
    });
  });
  describe('designer checks', () => {
    for (const check of CHECKS) {
      const known = KNOWN_GAPS[key]?.[check.name];
      (known ? it.fails : it)(check.name, async () => {
        const { m } = await run(c);
        expect(check.ok(m), `${check.name}: ${check.show(m)}${known ? ` (known gap: ${known})` : ''}`).toBe(true);
      });
    }
  });
});

/*
 * AI-32 Phase 1: the functional quality gate on every case. Flags off it is never evaluated by the pipeline (zero cost), so the bench judges
 * the final scene itself: the known designer gaps of the flags-off cases now show up as gate floor violations. Flags on (default) the gate
 * runs in shadow: it is traced and changes nothing. A bench run with AI_DESIGN_RULES_OVERRIDES=quality.floor:active arms it for 'on' too.
 */
const SHELL_ACTIVE = /(^|,)\s*quality\.floor:active/.test(process.env.AI_DESIGN_RULES_OVERRIDES ?? '');
describe.each(cases)('quality gate verdict: $start start, relations $relations, flags $flags', (c) => {
  const key = keyOf(c);
  it('is recorded; flags off: the known floor gaps are reported by the gate; flags on: traced, and in shadow no warning', async () => {
    const { r } = await run(c);
    const gate = gateOf(r), traced = tracedGate(r);
    if (c.flags === 'off') {
      expect(traced).toBeNull();
      const known = KNOWN_GAPS[key] ?? {};
      if (known['every chair has >= 0.6 m pull-out clearance behind it']) expect(gate.floor.some((f) => f.startsWith('dining.chairPullout:'))).toBe(true);
      if (known['living and dining footprints keep >= 0.9 m'] && known['living and dining footprints keep >= 0.9 m'].includes('0.2421')) expect(gate.floor.some((f) => f.startsWith('zones.separation:'))).toBe(true);
      // The gate reports the known gaps. (D3, owner decision 2026-12-01: this used to pass on 'gate.ok || comfort' only through the
      // comfort over-tuck notes of the flags-off chairs, 21 cm under the top; they now tuck 8 cm and the gaps show as floor violations.)
      if (Object.keys(known).length) expect(gate.floor.length + gate.comfort.length).toBeGreaterThan(0);
    } else {
      expect(traced).toMatchObject({ mode: SHELL_ACTIVE ? 'active' : 'shadow' });
      if (!SHELL_ACTIVE) expect(r.warnings).not.toContain('LAYOUT_QUALITY_FLOOR');
    }
  });
  it('parity (sofa + TV): the gate fails a seating.* floor on the start and final scene exactly where livingFloorCheck fails', async () => {
    const { r } = await run(c);
    for (const scene of [r.start, r.final]) {
      const legacy = livingFloorCheck(scene.items, r.dims, r.room.floorPolygon)!.pass;
      const gate = evaluateLayoutQuality(scene, { room: r.room, products: r.dims, mode: 'full', geometric: false });
      expect(!gate.functional.violations.some((v) => v.severity === 'floor' && v.ruleId.startsWith('seating.'))).toBe(legacy);
    }
  });
});

describe.each((['good', 'bad'] as const).map((start) => ({ start })))('quality gate shadow changes nothing: $start start', ({ start }) => {
  it('flags on with the gate in shadow and with the gate off give the same final scene and warnings', async () => {
    const on = await run({ start, relations: 'as-sent', flags: 'on' });
    const off = await run({ start, relations: 'as-sent', flags: 'on-gate-off' });
    expect(tracedGate(off.r)).toBeNull();
    expect(shadowEntries(off.r)).toEqual([]);
    if (SHELL_ACTIVE) return; // armed from the shell: 'on' is enforcing, compared in the next block instead
    expect(JSON.stringify(on.r.final)).toBe(JSON.stringify(off.r.final));
    expect(on.r.warnings).toEqual(off.r.warnings);
    expect(tracedGate(on.r)).not.toBeNull();
  });
});

/** The gate enforcing (quality.floor:active) on the flags-on cases: hard safety must hold; the designer checks are recorded, not asserted. */
const activeCases: Case[] = (['good', 'bad'] as const).flatMap((start) => (['as-sent', 'clean'] as const).map((relations) => ({ start, relations, flags: 'active' as const })));
describe.each(activeCases)('quality gate ACTIVE: $start start, relations $relations', (c) => {
  it('hard safety: every piece kept and placed, no BLOCK, no overlap, openings reachable', async () => {
    const { r, m } = await run(c);
    expect(r.failure).toBeNull();
    expect(m.lost).toEqual([]);
    expect(m.placed).toBe(8);
    expect(m.blockIssues, m.issues.join(' ')).toEqual([]);
    expect(m.overlapIssues, m.issues.join(' ')).toEqual([]);
    expect(m.inaccessibleOpeningIds).toEqual([]);
  });
  it('LAYOUT_QUALITY_FLOOR is in the response exactly when the traced final report fails the floor; designer checks are recorded', async () => {
    const { r, m } = await run(c);
    const traced = tracedGate(r)!;
    expect(traced.mode).toBe('active');
    expect(r.warnings.includes('LAYOUT_QUALITY_FLOOR')).toBe(!traced.ok);
    (metrics[keyOf(c)] as Record<string, unknown>).designerChecks = Object.fromEntries(CHECKS.map((x) => [x.name, { ok: x.ok(m), value: x.show(m) }]));
  });
});

/*
 * The relations route. The harness DOES send the scripted answers through the real tolerant parser (FakeAi calls request.parse, which is
 * relationsParserTolerant), so the "as sent" cases above exercise it. These tests feed the same raw elements straight to the parser and
 * record which fields of the sofa survive (a6 = sofa, a7 = TV unit).
 */
describe('relations parser: what survives of the sofa answers the model really sent', () => {
  const rest = [{ item: 'a1', zone: 'z-sw' }, { item: 'a2', zone: 'z-sw' }, { item: 'a3', zone: 'z-sw' }, { item: 'a4', zone: 'z-sw' }, { item: 'a5', zone: 'z-sw' },
    { item: 'a7', against: { wallIndex: 1 }, zone: 'z-ne' }, { item: 'a8', onSurface: 'a7' }];
  const sofaOf = (out: ReturnType<typeof parseRaw>) => out.relations.find((r) => r.item === 'a6');

  it('0a300935 stage 1: `facing` glued into the zone string is repaired (zone and facing both survive)', () => {
    const out = parseRaw([...rest, { item: 'a6', zone: "z-nw','facing':'a7" }]);
    metrics['parser|glued-zone'] = { sofa: sofaOf(out), repaired: out.repaired, dropped: out.dropped, trimmed: out.trimmed };
    expect(sofaOf(out)).toEqual({ item: 'a6', zone: 'z-nw', facing: 'a7' });
  });
  /** Was a gap (the parser kept the FIRST object and dropped the rest as DUPLICATE); since Phase 1 task 2 the objects are merged (relations.ts step 5b). */
  it('0a300935 stage 2: the sofa as two objects {zone} + {facing} keeps `facing` (the duplicate is merged, not dropped)', () => {
    const out = parseRaw([...rest, { item: 'a6', zone: 'z-left' }, { item: 'a6', facing: 'a7' }]);
    metrics['parser|duplicate-sofa'] = { sofa: sofaOf(out), dropped: out.dropped, trimmed: out.trimmed, count: out.relations.filter((r) => r.item === 'a6').length };
    expect(sofaOf(out)?.facing).toBe('a7');
  });
  it('the same two objects in the other order ({facing} first) keep the zone as well', () => {
    const out = parseRaw([...rest, { item: 'a6', facing: 'a7' }, { item: 'a6', zone: 'z-left' }]);
    metrics['parser|duplicate-sofa-reversed'] = { sofa: sofaOf(out), dropped: out.dropped, trimmed: out.trimmed };
    expect(sofaOf(out)).toEqual({ item: 'a6', facing: 'a7', zone: 'z-left' });
  });
  it('013a8fe8 later answer: {against, centeredOn} + {facing} keeps the wall relation and the facing', () => {
    const out = parseRaw([...rest, { item: 'a6', against: { wallIndex: 2 }, centeredOn: { type: 'zone', zoneId: 'z-sw' } }, { item: 'a6', facing: 'a7' }]);
    metrics['parser|duplicate-sofa-013a'] = { sofa: sofaOf(out), dropped: out.dropped, trimmed: out.trimmed };
    expect(sofaOf(out)).toMatchObject({ item: 'a6', against: { wallIndex: 2 }, facing: 'a7' });
  });
});

/*
 * AI-31 D3 (env AI_RELATIONS_CONTEXT=1): every row of a relations request is a moved item and carries `now`; its centre is the start scene's
 * pose rounded to cm (the table and the sofa have one start item each, the four chairs match the start's chair poses as a set). Same real
 * pipeline, scripted model ("clean" answers), 'on' flags plus the context flag.
 */
describe.each(['good', 'bad'] as const)('relations context: %s start', (start) => {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const startItems = (r: Run) => r.start.items.map((i) => ({ category: r.dims.get(i.productId)!.categorySlug, id: i.id, centre: [r2(i.position.x), r2(i.position.z)] as [number, number] }));
  it('the scripted relations call receives now for the moved items, matching the start poses', async () => {
    const { r } = await run({ start, relations: 'clean', flags: 'on-context' });
    expect(r.failure).toBeNull();
    const first = r.requests[0]!;
    metrics[`context|${start}`] = { rows: r.requests.map((rows) => rows.map((x) => ({ alias: x.alias, category: x.category, now: x.now }))) };
    expect(first.length).toBe(8);
    const at = startItems(r);
    for (const rows of r.requests) for (const row of rows) {
      expect(row.slot).toBe('moved');
      expect(row.now, `${row.alias} ${row.category}`).toBeDefined();
      expect(['north', 'east', 'south', 'west']).toContain(row.now!.faces);
      // Rows that moved last must equal a start pose of their category; chairs share a category, so the set is checked below.
      expect(at.filter((i) => i.category === row.category).map((i) => i.centre)).toContainEqual(row.now!.centreM);
    }
    const chairs = first.filter((x) => x.category === 'sandalye').map((x) => x.now!.centreM);
    expect(chairs.length).toBe(4);
    expect(new Set(chairs.map((c) => c.join(','))).size).toBe(4);
    // The wall the sofa/TV unit stand against in the start scene is named (good start: sofa on the west wall 3, TV unit on the east wall 1).
    const sofa = first.find((x) => x.category === 'kanepe')!.now!;
    expect(sofa.wall === undefined || Number.isInteger(sofa.wall)).toBe(true);
  });
  it('without the context flag the same run has no now anywhere', async () => {
    const { r } = await run({ start, relations: 'clean', flags: 'on' });
    expect(r.requests.length).toBeGreaterThan(0);
    for (const rows of r.requests) for (const row of rows) expect(row).not.toHaveProperty('now');
  });
});

/*
 * AI-33 Phase 2 (design 8.4): the floor-passing good start. Precondition: the start itself passes the gate with no violation at all and every
 * designer check. Then the real pipeline runs on it (flags on and off) and the movement is MEASURED: Phase 2 changes no placement, so this is
 * the "good input stays good" baseline for Phase 3, recorded honestly (KNOWN_MOVES lists what the code moves today).
 */
/** Floor-start cases whose final scene moves pieces today (measured 2026-12-02; Phase 2 does not change placement). */
// Flags off (greedy L1 only) throws the floor-passing start away like GOOD_START: every piece moves (TV unit 4.67 m to the other wall), and
// the final fails the gate (chairPullout chair-1/chair-3 0.55, zones.separation 0.029 m). Flags on keeps every piece exactly where it was.
const FLOOR_OFF_MOVES = 'all 8 pieces move (max 4.672 m); final gate floor: chairPullout x2, zones.separation 0.029 m';
const KNOWN_MOVES: Record<string, string> = { 'floor|as-sent|flags-off': FLOOR_OFF_MOVES, 'floor|clean|flags-off': FLOOR_OFF_MOVES };
const floorCases: Case[] = (['as-sent', 'clean'] as const).flatMap((relations) => (['on', 'off'] as const).map((flags) => ({ start: 'floor' as const, relations, flags })));
describe('floor-passing good start (GOOD_START_FLOOR): precondition', () => {
  it('the start passes the gate (functional.ok, floorCount 0, no violation) and every designer check', async () => {
    const { r } = await run({ start: 'floor', relations: 'clean', flags: 'off' });
    const gate = evaluateLayoutQuality(r.start, { room: r.room, products: r.dims, mode: 'full' });
    expect(gate.geometric.ok).toBe(true);
    expect(gate.functional.ok).toBe(true);
    expect(gate.metrics.floorCount).toBe(0);
    expect(gate.functional.violations).toEqual([]);
    const m = metricsOf(r, 'start');
    for (const check of CHECKS) expect(check.ok(m), `${check.name}: ${check.show(m)}`).toBe(true);
  });
});
describe.each(floorCases)('floor-passing good start: relations $relations, flags $flags', (c) => {
  const key = keyOf(c);
  it('hard safety: every piece kept and placed, no BLOCK, no overlap, openings reachable', async () => {
    const { r, m } = await run(c);
    expect(r.failure).toBeNull();
    expect(m.lost).toEqual([]);
    expect(m.placed).toBe(8);
    expect(m.blockIssues, m.issues.join(' ')).toEqual([]);
    expect(m.overlapIssues, m.issues.join(' ')).toEqual([]);
    expect(m.inaccessibleOpeningIds).toEqual([]);
  });
  it('designer checks and the gate on the final scene are recorded', async () => {
    const { r, m } = await run(c);
    (metrics[key] as Record<string, unknown>).designerChecks = Object.fromEntries(CHECKS.map((x) => [x.name, { ok: x.ok(m), value: x.show(m) }]));
    (metrics[key] as Record<string, unknown>).movement = movementOf(r);
    expect(gateOf(r).geometricOk).toBe(true);
  });
  (KNOWN_MOVES[key] ? it.fails : it)('good start preserved: no piece moves more than 5 cm or turns more than 5 deg', async () => {
    const { r } = await run(c);
    const mv = movementOf(r);
    expect(mv.moved, `${JSON.stringify(mv.moves)}${KNOWN_MOVES[key] ? ` (known: ${KNOWN_MOVES[key]})` : ''}`).toEqual([]);
  });
});

/*
 * AI-33 Phase 2 graph arm (design 7, 8.5 I5): AI_RELATION_GRAPH=shadow with the observer. The final scene and the warnings are identical to
 * the same flags without the graph (placement unchanged), and the 'hard-check' event carries the graph trace (capture-safe).
 */
const graphPairs = (['good', 'bad', 'floor'] as const).flatMap((start) => ([['on', 'on-graph'], ['off', 'off-graph']] as const).map(([base, graph]) => ({ start, base, graph })));
describe.each(graphPairs)('relation graph shadow: $start start, $graph vs $base', ({ start, base, graph }) => {
  it('placement unchanged; the trace has nodes / roles / edges / groups / unresolved / unsatisfied / diff / ms', async () => {
    const without = await run({ start, relations: 'as-sent', flags: base });
    const withGraph = await run({ start, relations: 'as-sent', flags: graph });
    expect(tracedGraph(without.r)).toBeNull();
    expect(JSON.stringify(withGraph.r.final)).toBe(JSON.stringify(without.r.final));
    expect(withGraph.r.warnings).toEqual(without.r.warnings);
    expect(withGraph.r.failure).toBe(without.r.failure);
    const t = tracedGraph(withGraph.r) as LayoutTrace | null;
    expect(t, 'graph trace on hard-check').not.toBeNull();
    expect(t!.error, JSON.stringify(t)).toBeUndefined();
    expect(t).toMatchObject({ v: 1, mode: 'shadow' });
    for (const k of ['nodes', 'edges', 'groups', 'unresolved', 'unsatisfied']) expect(Array.isArray(t![k]), k).toBe(true);
    expect(t!.counts.nodes).toBe(8);
    expect(t!.counts.roles).toBeGreaterThan(0);
    expect(t!.counts.edges).toBeGreaterThan(0);
    expect(t!.groups.map((g: { kind: string }) => g.kind).sort()).toEqual(['dining', 'seating']);
    expect(t!.diff).toHaveProperty('unexplained');
    expect(typeof t!.ms.build).toBe('number');
    expect(captureSafe(t)).toEqual(t);
    (metrics[keyOf({ start, relations: 'as-sent', flags: graph })] as Record<string, unknown>).graph = t;
  });
});

/*
 * AI-33 Phase 3 (design 7.4): the global layout score arms. AI_GLOBAL_LAYOUT_SCORE=shadow ranks and traces only (placement identical to the
 * base arm, trace on 'hard-check'); =experimental ships the selector's winner. MANDATORY ACCEPTANCE: the floor-passing good start with the
 * flags off (the greedy solve wrecks it; KNOWN_MOVES above, still `it.fails` for the legacy arm) keeps the baseline in the experimental arm.
 */
const scoreRelations = ['as-sent', 'clean'] as const;
describe.each(scoreRelations.flatMap((relations) => (['off-score-exp', 'on-score-exp'] as const).map((flags) => ({ start: 'floor' as const, relations, flags }))))(
  'global layout score ACCEPTANCE: floor-passing good start, relations $relations, flags $flags', (c) => {
    it('hard safety: every piece kept and placed, no BLOCK, no overlap, openings reachable', async () => {
      const { r, m } = await run(c);
      expect(r.failure).toBeNull();
      expect(m.lost).toEqual([]);
      expect(m.placed).toBe(8);
      expect(m.blockIssues, m.issues.join(' ')).toEqual([]);
      expect(m.overlapIssues, m.issues.join(' ')).toEqual([]);
      expect(m.inaccessibleOpeningIds).toEqual([]);
    });
    it('good start preserved: no piece moves more than 5 cm or turns more than 5 deg (the selector keeps the baseline)', async () => {
      const { r } = await run(c);
      const mv = movementOf(r), t = tracedScore(r);
      (metrics[keyOf(c)] as Record<string, unknown>).movement = mv;
      (metrics[keyOf(c)] as Record<string, unknown>).score = t && { winner: t.winner, legacyWinner: t.legacyWinner, changed: t.changed, decidedBy: t.decidedBy, rationale: t.rationale, ms: t.ms };
      expect(mv.moved, `${JSON.stringify(mv.moves)} score=${JSON.stringify(t && { winner: t.winner, decidedBy: t.decidedBy, rationale: t.rationale })}`).toEqual([]);
      expect(gateOf(r).ok).toBe(true);
    });
    it('design risk 4: the baseline-winner response equals the legacy response of the run whose solver left everything at input (flags on)', async () => {
      const exp = await run(c);
      const legacy = await run({ start: 'floor', relations: c.relations, flags: 'on' });
      expect(movementOf(legacy.r).moved).toEqual([]);
      const poses = (x: Run) => Object.fromEntries(x.final.items.map((i) => [i.id, [i.productId, i.anchor, i.parentItemId ?? null, i.position, i.rotationY]]));
      expect(poses(exp.r)).toEqual(poses(legacy.r));
      expect(exp.r.unplaced).toEqual(legacy.r.unplaced);
      expect(exp.r.warnings).toEqual(legacy.r.warnings);
      expect(exp.r.final.items.map((i) => i.id).sort()).toEqual(legacy.r.final.items.map((i) => i.id).sort());
    });
  });

const shadowPairs = (['good', 'bad', 'floor'] as const).flatMap((start) => ([['on', 'on-score-shadow'], ['off', 'off-score-shadow']] as const).map(([base, shadow]) => ({ start, base, shadow })));
describe.each(shadowPairs)('global layout score SHADOW: $start start, $shadow vs $base', ({ start, base, shadow }) => {
  it('placement and warnings unchanged; the hard-check event carries a complete, capture-safe layoutScore trace', async () => {
    const without = await run({ start, relations: 'as-sent', flags: base });
    const withScore = await run({ start, relations: 'as-sent', flags: shadow });
    expect(tracedScore(without.r)).toBeNull();
    expect(JSON.stringify(withScore.r.final)).toBe(JSON.stringify(without.r.final));
    expect(withScore.r.warnings).toEqual(without.r.warnings);
    expect(withScore.r.unplaced).toEqual(without.r.unplaced);
    expect(withScore.r.failure).toBe(without.r.failure);
    const t = tracedScore(withScore.r);
    expect(t, 'layoutScore on hard-check').not.toBeNull();
    expect(t!.error, JSON.stringify(t)).toBeUndefined();
    expect(t).toMatchObject({ v: 1, mode: 'shadow' });
    expect(t!.candidates.length).toBeGreaterThanOrEqual(2);
    expect(t!.candidates.some((x: { legacy?: true }) => x.legacy)).toBe(true);
    expect(t!.candidates.some((x: { baseline?: true }) => x.baseline)).toBe(true);
    expect(typeof t!.winner).toBe('string');
    expect(typeof t!.changed).toBe('boolean');
    expect(typeof t!.ms.total).toBe('number');
    expect(captureSafe(t)).toEqual(t);
    (metrics[keyOf({ start, relations: 'as-sent', flags: shadow })] as Record<string, unknown>).score = t;
  });
});

describe.each(scoreRelations.map((relations) => ({ relations })))('global layout score EXPERIMENTAL: bad start, relations $relations', ({ relations }) => {
  it('hard safety holds and the legacy gate floor count is never worse than the flags-on legacy result', async () => {
    const exp = await run({ start: 'bad', relations, flags: 'on-score-exp' });
    const legacy = await run({ start: 'bad', relations, flags: 'on' });
    expect(exp.r.failure).toBeNull();
    expect(exp.m.lost).toEqual([]);
    expect(exp.m.placed).toBe(8);
    expect(exp.m.blockIssues, exp.m.issues.join(' ')).toEqual([]);
    expect(exp.m.inaccessibleOpeningIds).toEqual([]);
    expect(gateOf(exp.r).floor.length).toBeLessThanOrEqual(gateOf(legacy.r).floor.length);
    const t = tracedScore(exp.r);
    (metrics[keyOf({ start: 'bad', relations, flags: 'on-score-exp' })] as Record<string, unknown>).score = t && { winner: t.winner, changed: t.changed, decidedBy: t.decidedBy, rationale: t.rationale };
  });
});

afterAll(() => {
  const file = process.env.EXACT7_METRICS_FILE;
  if (file) writeFileSync(file, JSON.stringify(metrics, null, 1));
});
