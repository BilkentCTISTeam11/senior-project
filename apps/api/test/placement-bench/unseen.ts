/**
 * Review of PR #138: rooms the AI-29 archetypes were NOT tuned on (fixtures/unseen-scenes.json), flag off vs AI_SEATING_GROUPS=1.
 * Offline (scripted FakeAi, no provider calls, no database). Each arm runs twice to check determinism.
 *   cd apps/api && TSX_TSCONFIG_PATH=test/placement-bench/tsconfig.json node --import tsx test/placement-bench/unseen.ts
 * Artifacts: out/placement-bench/review-unseen/{results.json,off.html,on.html,summary.md}; nothing under out/ is committed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { runScene, type BenchResult } from './run';
import { renderSheet } from './render';
import { REPO, catalogue, type BenchScene } from './scenes';

const scenes = JSON.parse(
  readFileSync(resolve(__dirname, 'fixtures/unseen-scenes.json'), 'utf8'),
) as BenchScene[];
for (const scene of scenes) {
  scene.room = RoomDocumentSchema.parse(scene.room);
  for (const item of [...scene.items, ...scene.fixed])
    if (!catalogue[item.productKey]) throw new Error(`Unknown fixture product: ${item.productKey}`);
}
function arm(on: boolean) {
  delete process.env.AI_SEATING_GROUPS;
  delete process.env.AI_SEATING_GENERATOR;
  if (on) process.env.AI_SEATING_GROUPS = '1';
}
const stable = (r: BenchResult) =>
  JSON.stringify({ scene: r.finalScene.items, unplaced: r.unplaced, failure: r.failure });
const row = (r: BenchResult, scene: BenchScene) => {
  const m = r.measurements.metrics,
    after = new Set(r.finalScene.items.map((i) => i.id));
  const moved = r.inputScene.items.filter((i) => {
    const z = r.finalScene.items.find((x) => x.id === i.id);
    return z && Math.hypot(z.position.x - i.position.x, z.position.z - i.position.z) > 0.5;
  }).length;
  return {
    id: r.id,
    completed: r.completed,
    failure: r.failure,
    mandatoryPass: r.measurements.passed,
    mandatoryFailed: Object.entries(r.measurements.mandatory)
      .filter(([, ok]) => !ok)
      .map(([k]) => k),
    placedRatio: Number(m.placedRatio.toFixed(3)),
    walkwayM: Number(m.walkwayWidthM.toFixed(2)),
    cohesion:
      m.groupCohesionBestSeat === null || m.groupCohesionBestSeat === undefined
        ? null
        : Number(m.groupCohesionBestSeat.toFixed(3)),
    coffeeGapsM: m.coffeeAccess.map((p) => Number(p.gapM.toFixed(2))),
    coffeeOk: m.coffeeAccess.every((p) => p.gapM >= 0.35 && p.gapM <= 0.5),
    focalSeatOk: m.seatTv.every((p) => p.ok),
    nightstandOk: m.bedNightstand.every((p) => p.ok),
    useZoneIntrusions: m.quality.useZoneIntrusions,
    unplaced: r.unplaced.map((u) => `${u.itemId}:${u.reason}`),
    // An item of a rearrange (flow A) that is no longer in the returned scene: the user's own furniture disappeared.
    lostInputItems:
      scene.flow === 'A' ? scene.items.map((i) => i.id).filter((id) => !after.has(id)) : [],
    movedOverHalfMetre: scene.flow === 'A' ? moved : null,
    seating: (r as { seating?: unknown }).seating ?? null,
    elapsedMs: r.elapsedMs,
  };
};
async function main() {
  const dir = resolve(REPO, 'out/placement-bench/review-unseen');
  mkdirSync(dir, { recursive: true });
  const out: Record<
    string,
    { rows: ReturnType<typeof row>[]; deterministic: boolean; results: BenchResult[] }
  > = {};
  for (const on of [false, true]) {
    const first: BenchResult[] = [],
      second: BenchResult[] = [];
    for (const scene of scenes) {
      arm(on);
      first.push(await runScene(structuredClone(scene)));
    }
    for (const scene of scenes) {
      arm(on);
      second.push(await runScene(structuredClone(scene)));
    }
    out[on ? 'on' : 'off'] = {
      rows: first.map((r, i) => row(r, scenes[i]!)),
      deterministic: first.every((r, i) => stable(r) === stable(second[i]!)),
      results: first,
    };
    writeFileSync(
      resolve(dir, `${on ? 'on' : 'off'}.html`),
      renderSheet(`review-unseen-${on ? 'on' : 'off'}`, first),
    );
  }
  const changed = scenes
    .filter((_, i) => stable(out.off!.results[i]!) !== stable(out.on!.results[i]!))
    .map((s) => s.id);
  writeFileSync(
    resolve(dir, 'results.json'),
    JSON.stringify(
      {
        scenes: scenes.length,
        changedByFlag: changed,
        off: { deterministic: out.off!.deterministic, rows: out.off!.rows },
        on: { deterministic: out.on!.deterministic, rows: out.on!.rows },
        finalScenes: Object.fromEntries(
          scenes.map((s, i) => [
            s.id,
            {
              off: out.off!.results[i]!.finalScene.items,
              on: out.on!.results[i]!.finalScene.items,
            },
          ]),
        ),
      },
      null,
      1,
    ),
  );
  const cell = (r: ReturnType<typeof row>) =>
    `${r.completed ? (r.mandatoryPass ? 'PASS' : `FAIL(${r.mandatoryFailed.join(',')})`) : r.failure} placed=${r.placedRatio} path=${r.walkwayM} coh=${r.cohesion ?? 'n/a'} coffee=${r.coffeeOk ? 'ok' : r.coffeeGapsM.join('/')} focal=${r.focalSeatOk ? 'ok' : 'NO'} night=${r.nightstandOk ? 'ok' : 'NO'} intr=${r.useZoneIntrusions}${r.lostInputItems.length ? ` LOST=${r.lostInputItems.join(',')}` : ''}${r.unplaced.length ? ` unplaced=${r.unplaced.join(',')}` : ''}`;
  const md = `| Scene | Flag off | Flag on |\n|---|---|---|\n${scenes.map((s, i) => `| ${s.id}${changed.includes(s.id) ? ' *' : ''} | ${cell(out.off!.rows[i]!)} | ${cell(out.on!.rows[i]!)} |`).join('\n')}\n\nDeterministic: off=${out.off!.deterministic} on=${out.on!.deterministic}. Changed by the flag (*): ${changed.length}/${scenes.length}.\n`;
  writeFileSync(resolve(dir, 'summary.md'), md);
  process.stdout.write(md);
}
main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : error}\n`);
  process.exitCode = 1;
});
