import * as distEngine from '@keyif/scene-engine';
import {
  detectGroups, footprintCorners, preferredFacingAngle, footprintOf, layoutKinds, LayoutRelationsSchema, placedItemRotationY, polygonDistance, wallsOf, type LayoutInput,
  type LayoutResult,
} from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { keepLayoutSolve, STOOL_HOSTS } from '../../../src/ai/propose/pipeline';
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
 * AI-19 (one more line per arm): dining/desk seats within 5° of square to their table and facing it, ring armchairs more than 5°
 * off square to the coffee table, FLOOR items more than 5° off every wall's quarter turns (rugs, poufs and plants left out), coffee
 * tables behind their sofa, placed bar stools the API host rule would drop (`stoolsWithoutHost`), seat-TV corridors crossed by a
 * dining table (metric only), secondary seats (every other FLOOR seating item within 3.5 m, poufs and model-`beside` seats included)
 * between the main seat and the TV or in its front slot, and planned curtains on a
 * wall where a TV stands that were placed. `--rows` lists each.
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
  /** AI-19 (rev 2 item 12, rev 3): square layouts. */
  chairs: number; chairsSquare: number; ringArmchairs: number; ringOffAxis: number; nonAxis: number; nonAxisSlugs: Map<string, number>;
  coffeeBehind: number; stoolsNoHost: number; corridorBlocked: number; secBetween: number; secFrontSlot: number; tvWindowCurtains: number; tvWindowCurtainsPlaced: number;
}

/** AI-19: degrees `a` is off the nearest quarter turn of `reference`. */
const offQuarter = (a: number, reference: number) => {
  const d = a - reference;
  return (Math.abs(Math.atan2(Math.sin(4 * d), Math.cos(4 * d))) / 4) * (180 / Math.PI);
};
const DINING_SEATS = new Set(['sandalye', 'misafir-sandalyesi']);
const DINING_TABLES = new Set(['yemek-masasi', 'toplanti-masasi']);
/** Rotation-free or wall-following FLOOR items the non-axis count leaves out (rugs lie under groups; poufs and plants are round). */
const AXIS_EXEMPT = new Set(['hali', 'kilim', 'paspas', 'puf', 'armut-koltuk', 'bitki']);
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
      chairs: 0, chairsSquare: 0, ringArmchairs: 0, ringOffAxis: 0, nonAxis: 0, nonAxisSlugs: new Map(), coffeeBehind: 0, stoolsNoHost: 0, corridorBlocked: 0,
      secBetween: 0, secFrontSlot: 0, tvWindowCurtains: 0, tvWindowCurtainsPlaced: 0,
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
        // AI-19 D (rev 2 item 9, metric only): a dining table in the viewing corridor (seat centre to TV centre, the seat's width).
        {
          const dx = ti.position.x - si.position.x, dz = ti.position.z - si.position.z, len = Math.hypot(dx, dz) || 1;
          const half = input.products.get(si.productId)!.width / 2;
          const nx = (-dz / len) * half, nz = (dx / len) * half;
          const corridor: [number, number][] = [
            [si.position.x + nx, si.position.z + nz], [ti.position.x + nx, ti.position.z + nz],
            [ti.position.x - nx, ti.position.z - nz], [si.position.x - nx, si.position.z - nz],
          ];
          const blocked = result.scene.items.some((i) => DINING_TABLES.has(describe(i.id)?.slug ?? '') && polygonDistance(corners(i), corridor) === 0);
          if (blocked) {
            s.corridorBlocked++;
            if (rows) lines.push(`${arm.name} view-corridor-blocked ${key} ${seat}`);
          }
        }
        // AI-19 G (rev 3): a secondary seat between the main seat and the TV, or in the main seat's front-of-TV slot.
        const tvDims = input.products.get(ti.productId)!, seatDims = input.products.get(si.productId)!;
        const tvRot = placedItemRotationY(ti, input.room.floorPolygon);
        const reach = tvDims.depth / 2 + 2.0 + seatDims.depth / 2;
        const slot = { x: ti.position.x + Math.sin(tvRot) * reach, z: ti.position.z + Math.cos(tvRot) * reach };
        for (const it of result.scene.items) {
          if (it.id === seat || it.anchor !== 'FLOOR' || !describe(it.id)?.kinds.includes('seating')) continue;
          const dx = ti.position.x - si.position.x, dz = ti.position.z - si.position.z;
          const len = Math.hypot(dx, dz) || 1;
          const t = ((it.position.x - si.position.x) * dx + (it.position.z - si.position.z) * dz) / (len * len);
          const lateral = Math.abs((it.position.x - si.position.x) * dz - (it.position.z - si.position.z) * dx) / len;
          const between = t > 0.05 && t < 0.95 && lateral < seatDims.width / 2;
          const inSlot = Math.hypot(it.position.x - slot.x, it.position.z - slot.z) < 0.6;
          if (between) s.secBetween++;
          if (inSlot) s.secFrontSlot++;
          if (rows && (between || inSlot)) lines.push(`${arm.name} secondary-${between ? 'between' : 'front-slot'} ${key} ${describe(it.id)!.slug} ${it.id}`);
        }
        if (rows && (angle > 30 || offGrid > 10)) lines.push(`${arm.name} pair ${key} ${seat} gap ${gap.toFixed(2)} m off-axis ${angle.toFixed(0)}° off-grid ${offGrid.toFixed(0)}°`);
      }
      // AI-19 A/C: chairs square to their table, ring armchairs square to the coffee table, coffee table behind its sofa.
      const polygon = input.room.floorPolygon;
      const rot = (i: PlacedItem) => placedItemRotationY(i, polygon);
      const facesTowards = (i: PlacedItem, t: PlacedItem) => degOff(input, i, t.position.x, t.position.z) < 90;
      const groups = ((arm.engine as Partial<typeof distEngine>).detectGroups ?? detectGroups)(
        result.scene.items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })), input.products, relations as never,
      );
      for (const g of groups) {
        const anchor = items.get(g.anchor);
        if (!anchor) continue;
        const coffee = g.members.map((m) => items.get(m.id)).find((i) => i && describe(i.id)?.slug === 'sehpa');
        for (const m of g.members) {
          const it = items.get(m.id);
          if (!it) continue;
          // Review 4: square means within 5° of the nearest table edge's inward normal (`preferredFacingAngle` with the pair the
          // solver would use), so a long-side chair looking along the table is not square.
          const ownDims = input.products.get(it.productId)!;
          const squareOff = (target: PlacedItem, rule: 'seat' | 'ring', offsetM: number) => {
            const preferred = preferredFacingAngle(input, result.scene, { facing: target.id, pair: { rule, target: target.id, offsetM } }, ownDims, [it.position.x, it.position.z]);
            return preferred === undefined ? 180 : (Math.abs(Math.atan2(Math.sin(rot(it) - preferred), Math.cos(rot(it) - preferred))) * 180) / Math.PI;
          };
          if ((g.type === 'dining' || g.type === 'desk') && m.role === 'seat') {
            s.chairs++;
            const off = squareOff(anchor, 'seat', 0.1);
            if (off <= 5) s.chairsSquare++;
            else if (rows) lines.push(`${arm.name} chair-not-square ${key} ${describe(it.id)!.slug} ${it.id} ${off.toFixed(0)}°`);
          }
          if (g.type === 'seating' && m.role === 'armchair' && coffee && !AXIS_EXEMPT.has(describe(it.id)?.slug ?? '')) {
            s.ringArmchairs++;
            const off = squareOff(coffee, 'ring', 0.45 + ownDims.depth / 2);
            if (off > 5) {
              s.ringOffAxis++;
              if (rows) lines.push(`${arm.name} armchair-off-axis ${key} ${describe(it.id)!.slug} ${it.id} ${off.toFixed(0)}°`);
            }
          }
        }
        if (g.type === 'seating' && coffee) {
          const a = rot(anchor);
          const local = (coffee.position.x - anchor.position.x) * Math.sin(a) + (coffee.position.z - anchor.position.z) * Math.cos(a);
          if (local < 0) {
            s.coffeeBehind++;
            if (rows) lines.push(`${arm.name} coffee-behind-sofa ${key} ${coffee.id}`);
          }
        }
      }
      // AI-19 C: FLOOR items more than 5° off every wall's quarter turns (rugs, poufs, plants left out).
      const wallAngles = wallsOf(polygon).map((w) => Math.atan2(w.dir[0], w.dir[1]));
      for (const it of result.scene.items) {
        const slug = describe(it.id)?.slug ?? '';
        if (it.anchor !== 'FLOOR' || AXIS_EXEMPT.has(slug) || !result.placed.some((p) => p.id === it.id)) continue;
        if (Math.min(...wallAngles.map((w) => offQuarter(rot(it), w))) > 5) {
          s.nonAxis++;
          s.nonAxisSlugs.set(slug, (s.nonAxisSlugs.get(slug) ?? 0) + 1);
          if (rows) lines.push(`${arm.name} non-axis ${key} ${slug} ${it.id}`);
        }
      }
      // AI-19 B: placed bar stools without a host (the API drops these pre-solve; the captured inputs predate that rule).
      const slugsIn = new Set([...result.scene.items].map((i) => describe(i.id)?.slug ?? ''));
      const host = [...STOOL_HOSTS].some((h) => slugsIn.has(h));
      const diningWithSeats = [...DINING_TABLES].some((t) => slugsIn.has(t)) && [...DINING_SEATS].some((c) => slugsIn.has(c));
      for (const it of result.placed) {
        const slug = describe(it.id)?.slug ?? '';
        if (!host && (slug === 'bar-taburesi' || (slug === 'tabure' && diningWithSeats))) {
          s.stoolsNoHost++;
          if (rows) lines.push(`${arm.name} stool-without-host ${key} ${it.id}`);
        }
      }
      // AI-19 H (rev 3): windows with a planned curtain (`onWindow`) on a wall where a FLOOR TV stands (within 0.4 m, so a TV standing
      // out of a curtain strip counts): curtain placed or not.
      const tvWalls = new Set(
        result.placed.filter((i) => describe(i.id)?.kinds.includes('focal')).flatMap((tv) => {
          const box = footprintCorners(footprintOf(tv, input.products.get(tv.productId)!, polygon));
          // Review 12: the wall the TV's back is to (within 10°), within 0.4 m of it and along its segment.
          const back = rot(tv);
          return wallsOf(polygon).filter((w) => {
            const along = (tv.position.x - w.start[0]) * w.dir[0] + (tv.position.z - w.start[1]) * w.dir[1];
            const normal = Math.atan2(w.inwardNormal[0], w.inwardNormal[1]);
            return Math.abs(Math.atan2(Math.sin(back - normal), Math.cos(back - normal))) <= (10 * Math.PI) / 180 && along >= 0 && along <= w.length
              && box.some(([x, z]) => Math.abs((x - w.start[0]) * w.inwardNormal[0] + (z - w.start[1]) * w.inwardNormal[1]) < 0.4);
          }).map((w) => w.index);
        }),
      );
      for (const r of relations as { item: string; onWindow?: string }[]) {
        if (!r.onWindow) continue;
        const opening = input.room.openings.find((o) => o.id === r.onWindow);
        if (!opening || !tvWalls.has(opening.wallIndex)) continue;
        s.tvWindowCurtains++;
        if (ids.has(r.item)) s.tvWindowCurtainsPlaced++;
        else if (rows) lines.push(`${arm.name} curtain-lost-on-tv-wall ${key} ${r.item}`);
      }
    }
    console.log(
      `${arm.name}: pairs ${s.pairs} inBand ${s.inBand} angle p50/p90 ${quantile(s.angles, 0.5)}/${quantile(s.angles, 0.9)} pairs>90 ${s.away90} `
      + `diagonalMain ${s.diagonal} secondary ${s.secondary} secAway ${s.secAway} placed ${s.placed}`
      + `${armIndex > 0 ? ` fewerPlaced ${s.fewer} essentialsLost ${s.essentialsLost}` : ''} pairUnplaced ${s.unplacedPair} `
      + `A kept/rejected ${s.a.kept}/${s.a.rejected} EXT kept/rejected ${s.ext.kept}/${s.ext.rejected} solve ${(s.ms / 1000).toFixed(1)} s`,
    );
    const slugs = [...s.nonAxisSlugs].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).map(([k, v]) => `${k}:${v}`).join(' ');
    console.log(
      `${arm.name} AI-19: chairs square ${s.chairsSquare}/${s.chairs} ring armchairs off-axis ${s.ringOffAxis}/${s.ringArmchairs} `
      + `non-axis items ${s.nonAxis}${slugs ? ` (${slugs})` : ''} coffee behind sofa ${s.coffeeBehind} stools without host ${s.stoolsNoHost} `
      + `view corridor blocked ${s.corridorBlocked} `
      + `secondary between ${s.secBetween} in front slot ${s.secFrontSlot} TV-wall curtains placed ${s.tvWindowCurtainsPlaced}/${s.tvWindowCurtains}`,
    );
  }
  for (const line of lines) console.log(line);
}

void main();
