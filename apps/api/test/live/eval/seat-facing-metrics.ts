import * as distEngine from '@keyif/scene-engine';
import {
  footprintCorners, footprintOf, layoutKinds, LayoutRelationsSchema, placedItemRotationY, polygonDistance, type LayoutInput, type LayoutResult,
} from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { keepLayoutSolve } from '../../../src/ai/propose/pipeline';
import { retargetSeats, type SeatRetargetEngine, type SeatRetargetLog } from '../../../src/ai/propose/seat-retarget';
import { deserialiseLayoutInput, loadCorpus } from './layout-capture';

/**
 * AI-18 (spec section 6.3): seat-facing metrics over captured layout corpora, $0 and offline. Each arm re-solves every captured
 * input with one scene-engine build and applies the pipeline's seat-TV re-targets through the same `retargetSeats` the API uses
 * (AI-16 A and, when the build has `floatingSeatRetarget`, AI-18 EXT), so the numbers mirror what a proposal would ship.
 *
 *   pnpm --filter @keyif/api exec tsx test/live/eval/seat-facing-metrics.ts <runId> [<runId> ...] [--solver <module>]... [--rows]
 *
 * `--solver` (repeatable) names a scene-engine entry module per arm (for example a scratch copy of an older `src/index`); without
 * it the one arm is the `@keyif/scene-engine` dist (rebuild it first). The first arm is the reference for `fewerPlaced` and
 * `essentialsLost`. Per arm: TV pairs (every FLOOR TV with its largest `facing` seat), in band (edge gap 1.4-3.6 m and <= 30°),
 * off-axis angle p50/p90, pairs > 90°, diagonal main seats (> 10° off the room axes), secondary seats (other FLOOR seating within
 * 3.5 m of the main seat) turned more than 90° from both the TV and the coffee table near the main seat (else the seat-TV
 * midpoint), placed, re-target decisions, solve time. `--rows` lists every pair over 30° or diagonal and every turned-away
 * secondary seat. Ids and numbers only.
 *
 * Caveats (review S6): the re-targets run on the captured input, which is the input the live pipeline kept, so a capture whose
 * live A or EXT was already kept has nothing left to re-target: the A/EXT counts are not live decision rates. Captures do not
 * record moved instances, so nothing is locked (PLACE_ONLY inputs may differ). `secondary` counts every FLOOR seating item,
 * poufs included (rotation-free, so they can inflate `secAway`).
 */
type Engine = SeatRetargetEngine & { solveLayout: (input: LayoutInput) => LayoutResult };

const OUT = resolve(__dirname, 'out');
const args = process.argv.slice(2);
const runs = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--solver');
const solverPaths = args.flatMap((a, i) => (args[i - 1] === '--solver' ? [resolve(a)] : []));
const rows = args.includes('--rows');
const load = createRequire(__filename);
const arms: { name: string; source: string; engine: Engine }[] = solverPaths.length
  ? solverPaths.map((path, i) => ({ name: String.fromCharCode(65 + i), source: path, engine: load(path) as Engine }))
  : [{ name: 'A', source: '@keyif/scene-engine dist', engine: distEngine as unknown as Engine }];
if (runs.length === 0) throw new Error('seat-facing-metrics: name at least one run id');
const corpus = loadCorpus(runs.map((runId) => ({ runId, dir: join(OUT, runId) })));

interface Stats {
  pairs: number; inBand: number; angles: number[]; away90: number; diagonal: number; secondary: number; secAway: number;
  placed: number; fewer: number; essentialsLost: number; unplacedPair: number; ms: number;
  a: { kept: number; rejected: number }; ext: { kept: number; rejected: number };
}
const degOff = (input: LayoutInput, seat: PlacedItem, x: number, z: number) => {
  const a = placedItemRotationY(seat, input.room.floorPolygon);
  const d = [x - seat.position.x, z - seat.position.z] as const;
  return (Math.abs(Math.atan2(d[0] * Math.cos(a) - d[1] * Math.sin(a), d[0] * Math.sin(a) + d[1] * Math.cos(a))) * 180) / Math.PI;
};
const quantile = (xs: number[], p: number) => {
  const a = [...xs].sort((x, y) => x - y);
  return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))]!.toFixed(1) : '-';
};

async function main(): Promise<void> {
  const reference = new Map<string, Set<string>>();
  const lines: string[] = [];
  console.log(`seat-facing metrics: runs ${runs.join(' ')}, ${corpus.entries.length} inputs`);
  for (const arm of arms) console.log(`arm ${arm.name}: ${arm.source}`);
  for (const [armIndex, arm] of arms.entries()) {
    const s: Stats = {
      pairs: 0, inBand: 0, angles: [], away90: 0, diagonal: 0, secondary: 0, secAway: 0, placed: 0, fewer: 0, essentialsLost: 0,
      unplacedPair: 0, ms: 0, a: { kept: 0, rejected: 0 }, ext: { kept: 0, rejected: 0 },
    };
    for (const entry of corpus.entries) {
      const key = `${entry.runId}/${entry.capture.cellKey}`;
      const captured = deserialiseLayoutInput(entry.capture.input);
      const started = performance.now();
      const plain = { solverInput: captured, result: arm.engine.solveLayout(captured) };
      const parsed = LayoutRelationsSchema.safeParse(captured.relations);
      const log: SeatRetargetLog = {};
      const kept = await retargetSeats(plain, parsed.success ? parsed.data : undefined, {
        solve: async (input) => ({ solverInput: input, result: arm.engine.solveLayout(input) }),
        canSolve: () => true,
        keep: (next, current) => keepLayoutSolve(next, current),
        locked: new Set(),
        engine: arm.engine,
      }, log);
      s.ms += performance.now() - started;
      if (log.a) s.a[log.a]++;
      if (log.ext) s.ext[log.ext]++;
      const input = kept.solverInput;
      const result = kept.result;
      s.placed += result.placed.length;
      const ids = new Set(result.placed.map((p) => p.id));
      if (armIndex === 0) reference.set(key, ids);
      else {
        const ref = reference.get(key)!;
        if (ids.size < ref.size) s.fewer++;
        for (const r of input.requests) if (r.essential && ref.has(r.itemId) && !ids.has(r.itemId)) s.essentialsLost++;
      }
      const describe = (id: string) => {
        const owner = input.requests.find((r) => r.itemId === id) ?? input.scene.items.find((i) => i.id === id);
        const dims = owner && input.products.get(owner.productId);
        return dims && owner ? { dims, kinds: layoutKinds(dims, owner.anchor), slug: dims.categorySlug ?? '' } : undefined;
      };
      const items = new Map(result.scene.items.map((i) => [i.id, i]));
      const relations = (input.relations as { items: { item: string; facing?: string }[] }).items;
      // Every FLOOR TV, requested or already in the scene (as `livingPairRetarget` pairs them).
      const tvs = [...new Set([...input.requests, ...input.scene.items].filter((r) => r.anchor === 'FLOOR').map((r) => ('itemId' in r ? r.itemId : r.id)))]
        .filter((id) => describe(id)?.kinds.includes('focal')).sort();
      for (const tv of tvs) {
        const partners = [...new Set(relations.flatMap((r) => (r.item === tv && r.facing ? [r.facing] : r.facing === tv ? [r.item] : [])))]
          .filter((id) => describe(id)?.kinds.includes('seating'));
        if (partners.length === 0) continue;
        const area = (id: string) => describe(id)!.dims.width * describe(id)!.dims.depth;
        const seat = partners.sort((a, b) => area(b) - area(a) || (a < b ? -1 : 1))[0]!;
        s.pairs++;
        const si = items.get(seat), ti = items.get(tv);
        if (!si || !ti) { s.unplacedPair++; continue; }
        const angle = degOff(input, si, ti.position.x, ti.position.z);
        const corners = (i: PlacedItem) => footprintCorners(footprintOf(i, input.products.get(i.productId)!, input.room.floorPolygon));
        const gap = polygonDistance(corners(si), corners(ti));
        s.angles.push(angle);
        if (gap >= 1.4 && gap <= 3.6 && angle <= 30) s.inBand++;
        if (angle > 90) s.away90++;
        const rot = ((placedItemRotationY(si, input.room.floorPolygon) * 180) / Math.PI) % 90;
        const offGrid = Math.min(Math.abs(rot), 90 - Math.abs(rot));
        if (offGrid > 10) s.diagonal++;
        const coffee = result.scene.items.find((i) => describe(i.id)?.slug === 'sehpa' && Math.hypot(i.position.x - si.position.x, i.position.z - si.position.z) < 2.5);
        const centre = coffee ? coffee.position : { x: (si.position.x + ti.position.x) / 2, z: (si.position.z + ti.position.z) / 2 };
        for (const it of result.scene.items) {
          if (it.id === seat || it.anchor !== 'FLOOR' || !describe(it.id)?.kinds.includes('seating')) continue;
          if (Math.hypot(it.position.x - si.position.x, it.position.z - si.position.z) > 3.5) continue;
          s.secondary++;
          const offTv = degOff(input, it, ti.position.x, ti.position.z), offCentre = degOff(input, it, centre.x, centre.z);
          if (offTv > 90 && offCentre > 90) {
            s.secAway++;
            if (rows) lines.push(`${arm.name} secondary-away ${key} ${describe(it.id)!.slug} ${it.id} tv ${offTv.toFixed(0)}° centre ${offCentre.toFixed(0)}°`);
          }
        }
        if (rows && (angle > 30 || offGrid > 10)) lines.push(`${arm.name} pair ${key} ${seat} gap ${gap.toFixed(2)} m off-axis ${angle.toFixed(0)}° off-grid ${offGrid.toFixed(0)}°`);
      }
    }
    console.log(
      `${arm.name}: pairs ${s.pairs} inBand ${s.inBand} angle p50/p90 ${quantile(s.angles, 0.5)}/${quantile(s.angles, 0.9)} pairs>90 ${s.away90} `
      + `diagonalMain ${s.diagonal} secondary ${s.secondary} secAway ${s.secAway} placed ${s.placed}`
      + `${armIndex > 0 ? ` fewerPlaced ${s.fewer} essentialsLost ${s.essentialsLost}` : ''} pairUnplaced ${s.unplacedPair} `
      + `A kept/rejected ${s.a.kept}/${s.a.rejected} EXT kept/rejected ${s.ext.kept}/${s.ext.rejected} solve ${(s.ms / 1000).toFixed(1)} s`,
    );
  }
  for (const line of lines) console.log(line);
}

void main();
