/**
 * OC-30 step 4 (`sc-5a`): the offline gate of the code-only checks V1 on recorded DETAILED runs (see `lib/oc30-step4.ts`). No
 * AI call, no database, no storage. Keep the run folders outside git: their transcripts hold the model's text.
 *
 *   pnpm --filter @keyif/api exec tsx scripts/oc30-step4-replay.ts <batch dir>      (every M<nn> run folder in the batch)
 *
 * Prints per run and build the V1 lines (hidden parts, twins that differ, what changed since the review, the joints not met with
 * the sc-4f and the sc-5a rules), the seeded twin asymmetries, then the gate. Exit 0 when the gate holds, else 1.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { jointLine, jointsUnmet } from '../src/photo-model/agent-joints';
import type { PartMesh } from '../src/photo-model/agent-thickness';
import { twinPairs } from '../src/photo-model/agent-twins';
import { readStoredBuild, seeded, v1Replay, type V1Build } from './lib/oc30-step4';

/** The batch-1 evaluation's joint true alarms (eval-result.json `syn.joints_check_validity`), as step 0's gate has them. */
const TRUE_ALARMS = [['M05-angel-berjer', 3], ['M47-teak-garden-armchair', 1], ['M24-madrid-bed', 1]] as const;
/** The three clean geometries (B-perception E4). */
const CLEAN = ['M35-tripod-floor-lamp', 'M26-round-coffee-table', 'M49-oak-bookcase'];
/** Step 0's gate on the joints: false cases left (M20 b2, M47 b2). */
const STEP0_FALSE_CASES = 2;
const SEED_MM = 15;
/** A mesh moved by `mm` along an axis (x by default). */
const shifted = (mesh: PartMesh, mm: number, axis: 0 | 1 | 2 = 0): PartMesh => {
  const tri = Float64Array.from(mesh.tri);
  for (let i = axis; i < tri.length; i += 3) tri[i] = tri[i]! + mm;
  const min = [...mesh.min] as [number, number, number], max = [...mesh.max] as [number, number, number];
  min[axis] += mm; max[axis] += mm;
  return { name: mesh.name, tri, min, max };
};

/** The V1 lines the agent would read on a build (the loop's path). */
const lines = (build: V1Build): string[] => build.lines;
const jointLinesOf = (results: V1Build['joints'], key: 'sc4f' | 'sc5a'): string[] => (results ? jointsUnmet(results[key]).map(jointLine).filter((line): line is string => line !== null) : []);

function main(): number {
  const batch = process.argv[2];
  if (!batch) { console.error('usage: oc30-step4-replay.ts <batch dir>'); return 2; }
  const names = readdirSync(batch).filter((name) => /^M\d/.test(name)).sort();
  const all = new Map<string, V1Build[]>();
  let slowest = 0;
  for (const name of names) {
    const builds = v1Replay(join(batch, name));
    all.set(name, builds);
    console.log(`\n== ${name}`);
    for (const build of builds) {
      slowest = Math.max(slowest, build.ms);
      const v1 = lines(build);
      const before = jointLinesOf(build.joints, 'sc4f'), now = jointLinesOf(build.joints, 'sc5a');
      console.log(`  b${build.build}: ${build.parts} parts, ${build.ms} ms, ${build.twins.length} twin pairs${build.entry.unread ? ', V1 NOT READ' : ''}${build.entry.others > 0 ? `, ${build.entry.others} other hidden (admin count)` : ''}`);
      for (const line of v1) console.log(`    - ${line}`);
      if (build.drift && build.drift.added.length > 0) console.log(`    (added since review b${build.drift.build}, not a line: ${build.drift.added.join(', ')})`);
      if (before.length > 0 || now.length > 0) console.log(`    joints: ${before.length} line(s) with sc-4f, ${now.length} with sc-5a${now.length > 0 ? `: ${now.join(' | ')}` : ''}`);
    }
  }

  // Seeded asymmetry: every twin pair of the clean products' last build, and of M47's and M54's (one call's twins), moved and widened.
  console.log('\n== seeded twins');
  let seededPairs = 0, fired = 0;
  const silent: string[] = [];
  for (const name of [...CLEAN, 'M47-teak-garden-armchair', 'M54-point-armchair', 'M05-angel-berjer']) {
    const builds = all.get(name) ?? [];
    const last = builds.at(-1);
    if (!last) continue;
    const stored = readStoredBuild(join(batch, name), last.build);
    if (!stored) continue;
    for (const pair of twinPairs(stored.meshes).filter((each) => each.ok)) {
      for (const how of ['offset', 'widen'] as const) {
        const edited = twinPairs(seeded(stored.meshes, pair.b, SEED_MM, how)).find((each) => each.a === pair.a && each.b === pair.b);
        seededPairs += 1;
        if (edited && !edited.ok) fired += 1;
        else silent.push(`${name} b${last.build} ${pair.a}~${pair.b} ${how}${edited ? ` (${edited.worstMm} mm)` : ' (no longer paired)'}`);
      }
    }
  }
  console.log(`seeded ${SEED_MM} mm on ${seededPairs} pair edits: ${fired} fired; silent: ${silent.join('; ') || 'none'}`);

  // Negative and burial seeds (architect review): the clean three's last build moved 30 mm along x (no twin line, one offset
  // line); M09 b2's display pushed 10 mm into the body (a line at that depth too).
  console.log('\n== seeded negatives and burial');
  const offCentre: string[] = [];
  for (const name of CLEAN) {
    const last = (all.get(name) ?? []).at(-1);
    if (!last) continue;
    const moved = v1Replay(join(batch, name), (build, meshes) => (build === last.build ? meshes.map((mesh) => shifted(mesh, 30)) : meshes)).find((entry) => entry.build === last.build)!;
    const ok = moved.entry.twins.length === 0 && moved.entry.offCentreMm === 30;
    if (!ok) offCentre.push(`${name} b${last.build}: twins ${moved.entry.twins.join(',')}, offset ${moved.entry.offCentreMm}`);
    console.log(`  ${name} b${last.build} moved 30 mm: ${moved.lines.length} line(s): ${moved.lines.join(' | ')}`);
  }
  const buried = v1Replay(join(batch, 'M09-camasir-makinesi'), (build, meshes) => (build === 2 ? meshes.map((mesh) => (mesh.name === 'display' ? shifted(mesh, 10, 1) : mesh)) : meshes)).find((entry) => entry.build === 2)!;
  const deep = buried.entry.hidden.includes('display');
  console.log(`  M09 b2 display 10.5 mm inside the body: ${deep ? 'line' : 'NO LINE'}: ${buried.lines.filter((line) => line.startsWith('display')).join(' | ')}`);

  // The gate.
  const m09 = all.get('M09-camasir-makinesi') ?? [];
  const flaggedIn = (build: number, part: string): boolean => (m09.find((entry) => entry.build === build)?.entry.hidden ?? []).includes(part);
  const m09b3 = flaggedIn(3, 'display') && flaggedIn(3, 'handle_slot');
  const m09b2 = ['display', 'handle_slot'].filter((part) => flaggedIn(2, part));
  const cleanLines = CLEAN.flatMap((name) => (all.get(name) ?? []).flatMap((build) => [...lines(build), ...jointLinesOf(build.joints, 'sc5a')].map((line) => `${name} b${build.build}: ${line}`)));
  const twinLines = [...all.entries()].flatMap(([name, builds]) => builds.flatMap((build) => build.twins.filter((pair) => !pair.ok).map((pair) => `${name} b${build.build} ${pair.a}~${pair.b}`)));
  const trueKept: string[] = [], trueLost: string[] = [], falseCases: string[] = [];
  let falseLines = 0, step0FalseLines = 0;
  for (const [name, builds] of all) for (const build of builds) {
    const now = jointLinesOf(build.joints, 'sc5a'), before = jointLinesOf(build.joints, 'sc4f');
    const truth = TRUE_ALARMS.some(([product, b]) => product === name && b === build.build);
    if (truth) (now.length > 0 ? trueKept : trueLost).push(`${name} b${build.build} (${now.length} of ${before.length} sc-4f lines)`);
    else {
      if (now.length > 0) { falseCases.push(`${name} b${build.build} (${now.length} lines)`); falseLines += now.length; }
      step0FalseLines += before.length;
    }
  }
  const unread = [...all.entries()].flatMap(([name, builds]) => builds.filter((build) => build.entry.unread === true).map((build) => `${name} b${build.build}`));
  console.log('\n== gate');
  console.log(`M09 display and handle_slot flagged in b3: ${m09b3}; flagged in b2: ${m09b2.join(', ') || 'none'} (see the spec: b2 buries them too)`);
  console.log(`V1 and joint lines on the clean three (M35, M26, M49 bookcase): ${cleanLines.length}${cleanLines.length > 0 ? `: ${cleanLines.join(' | ')}` : ''} (need <= 1)`);
  console.log(`twin lines on the stored builds: ${twinLines.length}${twinLines.length > 0 ? ` (${twinLines.join('; ')})` : ''}; seeded ${fired} of ${seededPairs} fired`);
  console.log(`joints: true alarms kept ${trueKept.join('; ') || 'none'}; lost ${trueLost.join('; ') || 'none'}`);
  console.log(`joints: false cases ${falseCases.length} (${falseCases.join('; ') || 'none'}), ${falseLines} lines; step 0's: ${STEP0_FALSE_CASES} cases, ${step0FalseLines} lines`);
  console.log(`visibility not read: ${unread.join(', ') || 'none'}; slowest build ${slowest} ms (visibility, twins and drift)`);
  console.log(`seeded negatives: off-centre ${offCentre.length === 0 ? 'silent on twins, one offset line each' : `FAILED: ${offCentre.join('; ')}`}; deep burial ${deep ? 'lined' : 'MISSED'}`);
  const ok = offCentre.length === 0 && deep && m09b3 && cleanLines.length <= 1 && twinLines.length === 0 && fired === seededPairs && seededPairs > 0 && trueLost.length === 0 && falseCases.length <= STEP0_FALSE_CASES && falseLines <= step0FalseLines;
  console.log(`gate ${ok ? 'PASSES' : 'FAILS'}`);
  return ok ? 0 : 1;
}

process.exitCode = main();
