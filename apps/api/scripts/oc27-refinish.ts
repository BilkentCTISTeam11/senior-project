/**
 * OC-27 step 0.3, the API half of the offline re-finish (see `lib/refinish-pack.ts`). No AI call, no database, no storage.
 *
 *   pnpm --filter @keyif/api exec tsx scripts/oc27-refinish.ts <pack> <out-dir> [--glb <path in the run folder>] [--finish f2]
 *   (or OC27_REFINISH_PACK=<pack> instead of the first argument)
 *
 * OC-27 step 1: `--finish f2` re-finishes with B1 and B2 (the comparison with `final/build.glb` is then expected to differ;
 * the exit code is 0 unless the input is bad). Without it the finish is the run's own (`f1`).
 *
 * Writes `<out-dir>/build.glb` (the version's build.glb as FINISH makes it) and `<out-dir>/finish-report.json`, and prints
 * its sha256 against the pack's `final/build.glb`. Exit 0 on a byte-for-byte match, 1 on a mismatch, 2 on bad input.
 * Keep `<out-dir>` outside git: the textures are crops of the vendor's photos.
 * Then run the worker half on `<out-dir>/build.glb` (`apps/worker/scripts/oc27-refinish-glb.ts`).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readRefinishPack, refinishPack, REFINISH_PACK_ENV } from './lib/refinish-pack';

/** JSON with every object's keys sorted. */
const canonical = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  : v));

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const glbAt = args.indexOf('--glb');
  const buildGlb = glbAt >= 0 ? args.splice(glbAt, 2)[1] : undefined;
  const finishAt = args.indexOf('--finish');
  const finishArg = finishAt >= 0 ? args.splice(finishAt, 2)[1] : 'f1';
  if (finishArg !== 'f1' && finishArg !== 'f2') {
    console.error('--finish is f1 or f2');
    return 2;
  }
  const packDir = args.length >= 2 ? args[0] : process.env[REFINISH_PACK_ENV];
  const outDir = args.length >= 2 ? args[1] : args[0];
  if (!packDir || !outDir) {
    console.error(`usage: oc27-refinish.ts <pack> <out-dir> [--glb <path>]   (or ${REFINISH_PACK_ENV}=<pack> oc27-refinish.ts <out-dir>)`);
    return 2;
  }
  const pack = readRefinishPack(resolve(packDir), buildGlb ? { buildGlb } : {});
  const result = await refinishPack(pack, finishArg);
  mkdirSync(resolve(outDir), { recursive: true });
  writeFileSync(join(resolve(outDir), 'build.glb'), result.glb);
  writeFileSync(join(resolve(outDir), 'finish-report.json'), `${JSON.stringify({ report: result.report, stored: pack.storedReport }, null, 2)}\n`);
  const match = pack.expectedBuildSha === null ? null : result.sha256 === pack.expectedBuildSha;
  console.log(JSON.stringify({
    run: pack.runId, promptVersion: pack.promptVersion, finish: finishArg, buildGlb: pack.buildGlb, declared: pack.declared,
    swatches: result.input.swatches.map((s) => ({ material: s.material, photo: s.photo !== null, minEdge: s.minEdge ?? null })),
    maxBytes: result.input.maxBytes, bytes: result.glb.byteLength,
    sha256: result.sha256, expected: pack.expectedBuildSha, match,
    // The database stores the report as jsonb, which reorders keys: compare with sorted keys.
    reportMatchesStored: canonical(result.report) === canonical(pack.storedReport),
    nextExpected: pack.expectedVersionSha,
  }, null, 2));
  return match === false && finishArg === 'f1' ? 1 : 0;
}

main().then((code) => process.exit(code), (error: unknown) => {
  console.error((error as Error).message);
  process.exit(2);
});
