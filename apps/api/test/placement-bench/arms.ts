import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { convexPolygonsOverlap, footprintCorners, footprintOf, placedItemRotationY, validateScene, wallsOf } from '@keyif/scene-engine';
import { captureSafe } from '../../src/ai/propose/proposal-trace';
import type { SeatingRecord } from '../../src/ai/propose/seating-group';
import { loadScenes, REPO, type BenchScene } from './scenes';
import { importCaptures } from './runner';
import { runScene, type BenchResult } from './run';
import { renderSheet } from './render';
import { answer, metrics as d2Metrics } from './d2';

/**
 * AI-29 step 1c bench arms. A = HEAD behaviour (flag off), B = ghost fix only (AI_SEATING_GROUPS=1, generator off),
 * C = flag on with the generator. Step 1's gain is credited to the generator by C against B.
 * Run: TSX_TSCONFIG_PATH=test/placement-bench/tsconfig.json node --import tsx test/placement-bench/arms.ts --run-id <id>
 */
export type Arm = 'A' | 'B' | 'C';
export function setArm(arm: Arm): void {
  delete process.env.AI_SEATING_GROUPS;
  delete process.env.AI_SEATING_GENERATOR;
  if (arm === 'A') return;
  process.env.AI_SEATING_GROUPS = '1';
  if (arm === 'B') process.env.AI_SEATING_GENERATOR = '0';
}

const POSE_M = 0.05, POSE_RAD = 2 * Math.PI / 180;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

function wallOf(r: BenchResult, id: string, scene: 'inputScene' | 'finalScene'): number | null {
  const item = r[scene].items.find((i) => i.id === id);
  if (!item) return null;
  let best = -1, bestD = Infinity;
  wallsOf(r.room.floorPolygon).forEach((w, index) => {
    const t = Math.max(0, Math.min(w.length, (item.position.x - w.start[0]) * w.dir[0] + (item.position.z - w.start[1]) * w.dir[1]));
    const d = Math.hypot(item.position.x - (w.start[0] + w.dir[0] * t), item.position.z - (w.start[1] + w.dir[1] * t));
    if (d < bestD) { bestD = d; best = index; }
  });
  return best;
}

const SEAT_SLUGS = new Set(['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk']);
/**
 * AI-29 r2 metric: seating items taller than the sill (minus 10 cm) whose footprint overlaps a window span (+0.1 m each side) within
 * 0.5 m of its wall. Any overlap counts (the generator cost is graded at 15% of the width); measured on the final scene.
 */
export function windowBlockedSeats(r: BenchResult): string[] {
  const products = new Map(r.products), walls = wallsOf(r.room.floorPolygon), blocked = new Set<string>();
  for (const o of r.room.openings.filter((x) => x.type === 'WINDOW')) {
    const w = walls[o.wallIndex];
    if (!w) continue;
    const a = o.offset - 0.1, b = o.offset + o.width + 0.1;
    const pt = (t: number, d: number): [number, number] => [w.start[0] + w.dir[0] * t + w.inwardNormal[0] * d, w.start[1] + w.dir[1] * t + w.inwardNormal[1] * d];
    const strip = [pt(a, 0), pt(b, 0), pt(b, 0.5), pt(a, 0.5)];
    for (const item of r.finalScene.items) {
      const dims = products.get(item.productId);
      if (!dims || !SEAT_SLUGS.has(dims.categorySlug ?? '') || dims.height <= o.sillHeight - 0.1) continue;
      if (convexPolygonsOverlap(footprintCorners(footprintOf(item, dims, r.room.floorPolygon)), strip)) blocked.add(item.id);
    }
  }
  return [...blocked].sort();
}

export function rowOf(r: BenchResult) {
  const products = new Map(r.products);
  const validation = validateScene(r.room, r.finalScene, products);
  const issues = (severity: string) => [...new Set(validation.issues.filter((i) => i.severity === severity).map((i) => i.code))].sort();
  const category = (id: string) => products.get(r.inputScene.items.find((i) => i.id === id)?.productId ?? '')?.categorySlug;
  const tv = r.inputScene.items.find((i) => category(i.id) === 'tv-unitesi');
  const moved = r.inputScene.items.filter((item) => {
    const next = r.finalScene.items.find((i) => i.id === item.id);
    return !next || Math.hypot(next.position.x - item.position.x, next.position.z - item.position.z) > POSE_M
      || Math.abs(wrap(placedItemRotationY(next, r.room.floorPolygon) - placedItemRotationY(item, r.room.floorPolygon))) > POSE_RAD;
  }).map((i) => i.id);
  const seating = (r as { seating?: SeatingRecord }).seating;
  const m = r.measurements, mm = m.metrics;
  const sameProducts = JSON.stringify(r.inputScene.items.map((i) => i.productId).sort()) === JSON.stringify(r.finalScene.items.map((i) => i.productId).sort());
  return {
    id: r.id, flow: r.flow, roomType: r.roomType, completed: r.completed, failure: r.failure,
    mandatoryPass: m.passed, failedMandatory: Object.entries(m.mandatory).filter(([, ok]) => !ok).map(([k]) => k),
    newBlocks: m.newBlocks.length, blocks: issues('BLOCK'), warnings: issues('WARNING'),
    placedRatio: mm.placedRatio, pathM: mm.walkwayWidthM, cohesion: mm.groupCohesionBestSeat,
    // 5 mm tolerance: the generator places the table exactly 0.35 m from a seat front, which float rounding can put at 0.3499999.
    coffeeOutsideComfort: r.completed && mm.coffeeAccess.some((p) => p.gapM < 0.345 || p.gapM > 0.505),
    noGoodFocalSeat: r.completed && mm.seatTv.some((p) => !p.ok),
    seatTv: mm.seatTv.map((p) => ({ seat: p.seatId, gapM: p.gapM === null ? null : Math.round(p.gapM * 100) / 100, angleDeg: p.angleDeg === null ? null : Math.round(p.angleDeg) })),
    coffeeGaps: mm.coffeeAccess.map((p) => Math.round(p.gapM * 100) / 100),
    productsAndCountsPreserved: r.flow === 'A' ? sameProducts : null,
    windowBlockedSeats: windowBlockedSeats(r),
    unplaced: r.unplaced.length,
    seating: seating ? { outcome: seating.outcome, intent: seating.intent, fallbackReason: seating.fallbackReason ?? null, reasons: seating.reasons } : null,
    tvWallKept: tv ? wallOf(r, tv.id, 'inputScene') === wallOf(r, tv.id, 'finalScene') : null,
    itemsMoved: moved.length, itemsMovedIds: moved, items: r.inputScene.items.length,
  };
}
export type Row = ReturnType<typeof rowOf>;

/** Flag off must be byte-identical to HEAD: compare arm A with a stored F0 baseline run (same code path, so same poses, scores, traces). */
export function identityVsBaseline(a: BenchResult[], baselineFile: string): { compared: number; differing: { id: string; fields: string[] }[] } | null {
  if (!existsSync(baselineFile)) return null;
  const base = (JSON.parse(readFileSync(baselineFile, 'utf8')) as { results: Record<string, unknown>[] }).results;
  const differing: { id: string; fields: string[] }[] = [];
  let compared = 0;
  for (const r of a) {
    const old = base.find((b) => b.id === r.id);
    if (!old) continue;
    compared++;
    const now = JSON.parse(JSON.stringify(r)) as Record<string, unknown>;
    const fields = ['finalScene', 'unplaced', 'measurements', 'inputScene', 'completed', 'failure'].filter((k) => JSON.stringify(now[k]) !== JSON.stringify(old[k]));
    const trace = (now.trace ?? {}) as Record<string, unknown>, oldTrace = (old.trace ?? {}) as Record<string, unknown>;
    for (const k of ['solverInput', 'solverResult']) if (JSON.stringify(trace[k]) !== JSON.stringify(oldTrace[k])) fields.push(`trace.${k}`);
    if (fields.length) differing.push({ id: r.id, fields });
  }
  return { compared, differing };
}
const stable = (r: BenchResult) => JSON.stringify([r.finalScene, r.unplaced, r.measurements]);
const pad = (n: number, w = 4) => String(n).padStart(w);

export async function runArms(scenes: BenchScene[], say: (s: string) => void) {
  const out: Record<Arm, BenchResult[]> = { A: [], B: [], C: [] };
  const deterministic: Record<string, boolean> = {};
  for (const arm of ['A', 'B', 'C'] as Arm[]) {
    setArm(arm);
    for (const scene of scenes) {
      const r = await runScene(scene);
      out[arm].push(r);
      if (arm === 'C') deterministic[scene.id] = stable(r) === stable(await runScene(scene));
      say(`${arm} ${scene.id}: ${r.measurements.passed ? 'PASS' : 'FAIL'}`);
    }
  }
  setArm('A');
  return { out, deterministic };
}

type Intent = 'tv' | 'conversation';
export async function runPaired(say: (s: string) => void) {
  const base = loadScenes().filter((s) => ['a-owner', 'a-wide', 'a-narrow'].includes(s.id));
  const rows: { room: string; intent: Intent; arm: Arm; result: BenchResult; metrics: ReturnType<typeof d2Metrics>; row: Row }[] = [];
  for (const arm of ['A', 'B', 'C'] as Arm[]) {
    setArm(arm);
    for (const scene of base) for (const intent of ['tv', 'conversation'] as const) {
      const s = { ...scene, id: `${scene.id}-${intent}`, script: `D2 designer scripted ${intent}` };
      // Only arm C reads the intent (and only with the flag on); arms A/B never see the field.
      const result = await runScene(s, true, (request) => answer(request, intent), arm === 'C' ? intent : undefined);
      rows.push({ room: scene.id, intent, arm, result, metrics: d2Metrics(result), row: rowOf(result) });
      say(`D2 ${arm} ${s.id}: ${result.completed ? 'complete' : result.failure}`);
    }
  }
  setArm('A');
  return rows;
}

const f = (n: number | null | undefined, d = 2) => (n === null || n === undefined ? 'n/a' : n.toFixed(d));
const yes = (b: boolean | null) => (b === null ? 'n/a' : b ? 'yes' : 'NO');

function markdown(runId: string, scenes: BenchScene[], arms: Awaited<ReturnType<typeof runArms>>, paired: Awaited<ReturnType<typeof runPaired>>, meta: object, identity: ReturnType<typeof identityVsBaseline>): string {
  const rows = (arm: Arm) => arms.out[arm].map(rowOf);
  const A = rows('A'), B = rows('B'), C = rows('C');
  const living = (r: Row) => r.roomType === 'LIVING';
  const eligible = (r: Row) => r.flow === 'A' && living(r);
  const cRows = C.filter(eligible);
  const reasonOf = (r: Row) => r.seating?.fallbackReason ?? null;
  const fallbacks = cRows.filter((r) => r.seating?.outcome === 'FALLBACK');
  const committed = cRows.filter((r) => r.seating?.outcome === 'COMMITTED');
  const already = cRows.filter((r) => r.seating?.outcome === 'ALREADY_GOOD');
  const comfortList = (rs: Row[], key: 'coffeeOutsideComfort' | 'noGoodFocalSeat') => rs.filter((r) => living(r) && r[key]).map((r) => r.id).join(', ') || 'none';
  const blockedList = (rs: Row[]) => `${rs.reduce((n, r) => n + r.windowBlockedSeats.length, 0)} (${rs.filter((r) => r.windowBlockedSeats.length).map((r) => `${r.id}:${r.windowBlockedSeats.length}`).join(', ') || 'none'})`;
  const line = (r: Row) => `| ${r.id} | ${r.mandatoryPass ? 'PASS' : 'FAIL'}${r.failedMandatory.length ? ` (${r.failedMandatory.join(',')})` : ''} | ${r.blocks.join(',') || '-'} / ${r.warnings.join(',') || '-'} | ${r.seating ? `${r.seating.outcome}${reasonOf(r) ? ` ${reasonOf(r)}` : ''}${r.seating.reasons.length > 1 ? ` [${r.seating.reasons.join(',')}]` : ''}` : '-'} | ${yes(r.tvWallKept)} | ${r.itemsMoved}/${r.items} | ${f(r.placedRatio)} | ${f(r.pathM, 1)} | ${r.coffeeGaps.join(', ') || '-'} | ${r.seatTv.map((p) => `${p.seat}:${f(p.gapM)}m/${p.angleDeg ?? 'n/a'}°`).join(' ') || '-'} | ${r.coffeeOutsideComfort ? 'x' : ''}${r.noGoodFocalSeat ? 'F' : ''} |`;
  const header = '| Scene | Mandatory | Validator BLOCK / WARNING | Seating decision (fallback reason) | TV wall kept | Items moved | Placed | Path m | Coffee gaps m | Seat TV gap/angle | Flags (x coffee, F focal) |\n|---|---|---|---|---|---|---:|---:|---|---|---|\n';
  const summary = (name: string, rs: Row[]) => `| ${name} | ${rs.filter((r) => r.mandatoryPass).length}/${rs.length} | ${rs.reduce((s, r) => s + r.newBlocks, 0)} | ${rs.filter((r) => living(r) && r.coffeeOutsideComfort).length} | ${rs.filter((r) => living(r) && r.noGoodFocalSeat).length} | ${rs.filter((r) => r.productsAndCountsPreserved === false).length} |`;
  const deltaRows = A.map((a, i) => ({ a, b: B[i]!, c: C[i]! })).filter(({ a, b, c }) => JSON.stringify([a.itemsMovedIds, a.seatTv, a.coffeeGaps, a.pathM]) !== JSON.stringify([c.itemsMovedIds, c.seatTv, c.coffeeGaps, c.pathM]) || JSON.stringify([a.itemsMovedIds, a.coffeeGaps]) !== JSON.stringify([b.itemsMovedIds, b.coffeeGaps]));
  const paired6 = (arm: Arm) => paired.filter((p) => p.arm === arm);
  const pairLine = (p: (typeof paired)[number]) => {
    const m = p.metrics, tv = m.mainTv;
    const pairs = m.seatPairs.map((s) => Math.max(s.aAngleDeg, s.bAngleDeg));
    const meanFacing = pairs.length ? pairs.reduce((a, b) => a + b, 0) / pairs.length : null;
    return `| ${p.room} | ${p.intent} | ${p.arm} | ${p.row.seating ? `${p.row.seating.outcome}${reasonOf(p.row) ? ` ${reasonOf(p.row)}` : ''}` : '-'} | ${tv ? `${f(tv.gapM)} / ${Math.round(tv.angleDeg)}` : 'n/a'} | ${f(meanFacing, 0)} | ${m.coffeeGaps.map((g) => f(g.gapM)).join(', ') || '-'} | ${p.row.mandatoryPass ? 'PASS' : 'FAIL'} | ${p.row.blocks.join(',') || '-'} |`;
  };
  const direction = (room: string, arm: Arm) => {
    const t = paired.find((p) => p.room === room && p.arm === arm && p.intent === 'tv'), c = paired.find((p) => p.room === room && p.arm === arm && p.intent === 'conversation');
    if (!t || !c) return 'n/a';
    const ang = (p: typeof t) => p.metrics.mainTv?.angleDeg ?? null;
    const facing = (p: typeof t) => { const v = p.metrics.seatPairs.map((s) => Math.max(s.aAngleDeg, s.bAngleDeg)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const same = JSON.stringify(t.result.finalScene.items) === JSON.stringify(c.result.finalScene.items);
    const tvBetter = ang(t) !== null && ang(c) !== null ? ang(t)! < ang(c)! - 1 : null;
    const convBetter = facing(t) !== null && facing(c) !== null ? facing(c)! < facing(t)! - 1 : null;
    return `${same ? 'IDENTICAL layouts' : 'layouts differ'}; tv main-seat angle ${f(ang(t), 0)} (tv) vs ${f(ang(c), 0)} (conv) -> tv-intent better: ${tvBetter === null ? 'n/a' : tvBetter}; mean seat-pair angle ${f(facing(t), 0)} (tv) vs ${f(facing(c), 0)} (conv) -> conversation better: ${convBetter === null ? 'n/a' : convBetter}`;
  };
  const owner10 = A.filter((r) => r.mandatoryPass).map((r) => r.id);
  const unchanged = (id: string) => { const i = A.findIndex((r) => r.id === id); return JSON.stringify(arms.out.A[i]!.finalScene.items) === JSON.stringify(arms.out.C[i]!.finalScene.items); };
  const ratings = JSON.parse(readFileSync(resolve(REPO, 'docs/tasks/ai/AI-28-F0-ratings-owner.json'), 'utf8')) as { ratings?: Record<string, string> } & Record<string, string>;
  const rated = (ratings.ratings ?? ratings) as Record<string, string>;
  const directUse = Object.entries(rated).filter(([, v]) => v === 'direct-use').map(([k]) => k);
  const changedDirect = directUse.filter((id) => A.some((r) => r.id === id) && !unchanged(id));
  const unusableLiving = ['a-owner', 'a-wide', 'a-capture-1', 'a-balcony'];
  const changedUnusable = unusableLiving.filter((id) => !unchanged(id));
  return `# AI-29 step 1c results (bench arms A / B / C)

Run: \`${runId}\`. Offline scripted FakeAi, real pipeline, ${scenes.length} scenes + D2 paired intents. No live calls, no DB.
Arms: **A** = HEAD, flag off. **B** = \`AI_SEATING_GROUPS=1\`, generator off (ghost fix only). **C** = flag on, generator on.
Reproduce: \`cd apps/api && pnpm exec tsx\`-equivalent: \`TSX_TSCONFIG_PATH=test/placement-bench/tsconfig.json node --import tsx test/placement-bench/arms.ts --run-id ${runId}\`.
Sketch sheet for the owner (C results, 3-way rating control): \`out/placement-bench/${runId}/index.html\`.

## Summary

| Arm | Mandatory pass | New validator BLOCKs (sum) | coffeeOutsideComfort (living) | noGoodFocalSeat (living) | Product/count violations |
|---|---:|---:|---:|---:|---:|
${summary('A', A)}
${summary('B', B)}
${summary('C', C)}

Living scenes: ${A.filter(living).length} (A-flow ${A.filter(eligible).length}, B-flow ${A.filter((r) => r.flow === 'B' && living(r)).length}). B-flow scenes are FULL_ROOM: the group logic is a rearrange feature (PLACE_ONLY + allowMoveManual) and does not run there, so arms B/C equal A for them (step 2 covers FULL_ROOM).

- coffeeOutsideComfort, living scenes: A: ${comfortList(A, 'coffeeOutsideComfort')} | B: ${comfortList(B, 'coffeeOutsideComfort')} | C: ${comfortList(C, 'coffeeOutsideComfort')}
- noGoodFocalSeat, living scenes: A: ${comfortList(A, 'noGoodFocalSeat')} | B: ${comfortList(B, 'noGoodFocalSeat')} | C: ${comfortList(C, 'noGoodFocalSeat')}
- windowBlockedSeats (seats overlapping a window span +0.1 m within 0.5 m of its wall, all scenes): A: ${blockedList(A)} | B: ${blockedList(B)} | C: ${blockedList(C)}

## Fallback rate (arm C, generator decision)

- A-flow living scenes (eligible): ${cRows.length}; committed ${committed.length}; ALREADY_GOOD (existing layout kept, arm A result) ${already.length}; fallback ${fallbacks.length} = ${(100 * fallbacks.length / Math.max(1, cRows.length)).toFixed(0)}%.
- All 17 living scenes (B-flow counted as fallback because the group logic is out of scope there): ${fallbacks.length + A.filter((r) => r.flow === 'B' && living(r)).length}/${A.filter(living).length} = ${(100 * (fallbacks.length + A.filter((r) => r.flow === 'B' && living(r)).length) / Math.max(1, A.filter(living).length)).toFixed(0)}%.
- Reasons: ${fallbacks.map((r) => `${r.id}=${reasonOf(r)}`).join('; ') || 'none'}.

## Per-scene, arm C (flag on with generator)

${header}${C.map(line).join('\n')}

## Per-scene, arm B (ghost fix only)

${header}${B.map(line).join('\n')}

## Per-scene, arm A (HEAD)

${header}${A.map(line).join('\n')}

## Scenes where C or B differ from A (moved items / seat-TV / coffee gaps / path)

${deltaRows.map(({ a, b, c }) => `- ${a.id}: A moved [${a.itemsMovedIds.join(',')}] coffee ${a.coffeeGaps.join('/') || '-'}; B moved [${b.itemsMovedIds.join(',')}] coffee ${b.coffeeGaps.join('/') || '-'}; C moved [${c.itemsMovedIds.join(',')}] coffee ${c.coffeeGaps.join('/') || '-'} (${c.seating?.outcome ?? 'no seating record'})`).join('\n') || '- none'}

## Scenes that passed the mandatory checks in A (direct-use candidates; owner ratings are in AI-28-F0-ratings-owner.json) and whether C changed their layout

${owner10.map((id) => `- ${id}: ${unchanged(id) ? 'unchanged (identical item poses)' : 'CHANGED'}`).join('\n')}

## The ${directUse.length} owner-rated direct-use scenes (AI-28-F0-ratings-owner.json) under arm C

${directUse.map((id) => `- ${id}: ${unchanged(id) ? 'unchanged (identical item poses)' : `CHANGED (${C.find((r) => r.id === id)?.seating?.outcome ?? 'n/a'}; moved ${C.find((r) => r.id === id)?.itemsMoved}/${C.find((r) => r.id === id)?.items}; mandatory ${C.find((r) => r.id === id)?.mandatoryPass ? 'PASS' : 'FAIL'})`}`).join('\n')}

Changed: ${changedDirect.length ? changedDirect.join(', ') : 'none'} (${changedDirect.length}/${directUse.length}). A changed layout is a risk, not an improvement.

## The 4 unusable A-flow living scenes under arm C (must change)

${unusableLiving.map((id) => `- ${id}: ${unchanged(id) ? 'UNCHANGED' : 'changed'} (${C.find((r) => r.id === id)?.seating?.outcome ?? 'n/a'})`).join('\n')}

Changed: ${changedUnusable.length}/${unusableLiving.length}.

## Flag off is byte-identical (arm A vs the stored F0 baseline run \`f0-baseline-20261110\`)

${identity ? `${identity.compared} scenes compared field by field (finalScene, unplaced, measurements, inputScene, solver input and result): ${identity.differing.length ? `DIFFERENT: ${identity.differing.map((d) => `${d.id} [${d.fields.join(',')}]`).join('; ')}` : 'all identical.'}` : 'baseline file not found.'}

## Determinism (arm C, two runs per scene)

${Object.entries(arms.deterministic).every(([, v]) => v) ? 'All scenes replay identically (finalScene, unplaced, measurements).' : `NOT deterministic: ${Object.entries(arms.deterministic).filter(([, v]) => !v).map(([k]) => k).join(', ')}`}

## D2 paired intents (a-owner, a-wide, a-narrow; scripted A5 per intent)

| Room | Intent | Arm | Seating decision | TV edge m / angle deg (main seat) | Mean worst seat-pair facing deg | Coffee gaps m | Mandatory | BLOCK |
|---|---|---|---|---|---|---|---|---|
${['A', 'B', 'C'].flatMap((arm) => paired6(arm as Arm).map(pairLine)).join('\n')}

Direction check (arm C):
${['a-owner', 'a-wide', 'a-narrow'].map((room) => `- ${room}: ${direction(room, 'C')}`).join('\n')}

Direction check (arm A, for contrast):
${['a-owner', 'a-wide', 'a-narrow'].map((room) => `- ${room}: ${direction(room, 'A')}`).join('\n')}

## Notes and limits

- Fallback = today's path unchanged (arm A behaviour, no ghost fix), reason recorded in the proposal trace (\`phase: seating\`, with the generator's candidate costs) and in results.json.
- Any generator reason code (TV_WALL_MOVED, NEEDS_SECOND_ZONE, NO_SEATING, ...) is a fallback by decision; a rest-solve that is blocked or leaves a moved item unplaced also falls back (REST_SOLVE_*, REST_ITEM_UNPLACED).
- Metrics are diagnostic; a metric gain is not an improvement claim. See the visual verdict in the hand-off report.

Metadata:

\`\`\`json
${JSON.stringify(meta, null, 2)}
\`\`\`
`;
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const runId = args.includes('--run-id') ? args[args.indexOf('--run-id') + 1] : 'ai29-step1c';
  if (!runId || !/^[a-zA-Z0-9_-]+$/.test(runId)) throw new Error('Invalid run id');
  const captures = importCaptures('/Users/utkukaya/renoda-captures/layout');
  // The 25-scene F0 set: 24 fixtures plus the one real capture of the baseline run (later local captures are not part of it).
  const scenes = [...loadScenes(), ...captures.scenes.filter((s) => s.id === 'a-capture-1')];
  const say = (s: string) => process.stdout.write(`${s}\n`);
  const arms = await runArms(scenes, say);
  const paired = await runPaired(say);
  const identity = identityVsBaseline(arms.out.A, resolve(REPO, 'out/placement-bench/f0-baseline-20261110/results.json'));
  const dir = resolve(REPO, 'out/placement-bench', runId);
  mkdirSync(dir, { recursive: true });
  const meta = { runId, gitHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim(), capturedAt: new Date().toISOString(),
    arms: { A: 'flag off', B: 'AI_SEATING_GROUPS=1 AI_SEATING_GENERATOR=0', C: 'AI_SEATING_GROUPS=1' }, scenes: scenes.length };
  writeFileSync(resolve(dir, 'results.json'), JSON.stringify({ meta, identity, rows: { A: arms.out.A.map(rowOf), B: arms.out.B.map(rowOf), C: arms.out.C.map(rowOf) }, deterministic: arms.deterministic,
    paired: paired.map((p) => ({ room: p.room, intent: p.intent, arm: p.arm, row: p.row, metrics: p.metrics })),
    seatingTraces: arms.out.C.map((r) => ({ id: r.id, seating: (r as { seating?: unknown }).seating ?? null })) }, null, 2));
  writeFileSync(resolve(dir, 'results-C-full.json'), JSON.stringify({ meta, results: arms.out.C }, null, 2));
  writeFileSync(resolve(dir, 'fixtures.json'), JSON.stringify(captureSafe({ scenes }), null, 2));
  writeFileSync(resolve(dir, 'index.html'), renderSheet(runId, arms.out.C));
  writeFileSync(resolve(REPO, 'docs/tasks/ai/AI-29-step1-results.md'), markdown(runId, scenes, arms, paired, meta, identity));
  say(dir);
}
if (require.main === module) main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.stack : 'arms bench failed'}\n`); process.exitCode = 1; });
void pad;
