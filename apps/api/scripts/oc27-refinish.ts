/**
 * OC-27 step 0.3, the API half of the offline re-finish (see `lib/refinish-pack.ts`). No AI call, no database, no storage.
 *
 *   pnpm --filter @keyif/api exec tsx scripts/oc27-refinish.ts <pack> <out-dir> [--glb <path in the run folder>] [--finish f2]
 *     [--colour-region <material>=<photo>:<x0>,<y0>,<x1>,<y1> ...] [--close-up <photo> ...]
 *   (or OC27_REFINISH_PACK=<pack> instead of the first argument)
 *
 * OC-27 step 1: `--finish f2` re-finishes with B1 and B2 (the comparison with `final/build.glb` is then expected to differ;
 * the exit code is 0 unless the input is bad). Without it the finish is the run's own (`f1`).
 * OC-27 §4.2a: `--colour-region` (repeatable, up to 3 per material) gives what an sc-4a agent's `colour_regions` would, in the
 * photo's ORIGINAL pixels; under `f2` they replace the version's own and reach FINISH's input exactly as the loop passes them
 * (B1 measures them: the swatch's reference unless a pin or a revised colour comes first). `--close-up` (repeatable) names a
 * CLOSEUP-slot photo, on which a region is refused. Both are ignored under `f1`.
 *
 * OC-30 step 1: `--finish f4 --library-dir <export> --library <material>=<slug>[@<scale>][:90] ...` re-finishes with library
 * materials read from a library export folder (`scripts/matlib-export.ts`; rows and sha256-checked maps, no database and no
 * bucket here). Under f4 the `--colour-region`s reach FINISH for every material, with or without a swatch.
 *
 * Writes `<out-dir>/build.glb` (the version's build.glb as FINISH makes it) and `<out-dir>/finish-report.json`, and prints
 * its sha256 against the pack's `final/build.glb`. Exit 0 on a byte-for-byte match, 1 on a mismatch, 2 on bad input.
 * Keep `<out-dir>` outside git: the textures are crops of the vendor's photos.
 * Then run the worker half on `<out-dir>/build.glb` (`apps/worker/scripts/oc27-refinish-glb.ts`).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseColourRegionArg, readRefinishPack, refinishPack, REFINISH_PACK_ENV, type PackColourRegion } from './lib/refinish-pack';
import { fileLibraryResolver, parseLibraryChoice, type LibraryChoice } from '../src/photo-model/library-store';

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
  if (finishArg !== 'f1' && finishArg !== 'f2' && finishArg !== 'f3' && finishArg !== 'f4') {
    console.error('--finish is f1, f2, f3 or f4');
    return 2;
  }
  const dirAt = args.indexOf('--library-dir');
  const libraryDir = dirAt >= 0 ? args.splice(dirAt, 2)[1] : undefined;
  const choices: LibraryChoice[] = [];
  for (let at = args.indexOf('--library'); at >= 0; at = args.indexOf('--library')) {
    const choice = parseLibraryChoice(args.splice(at, 2)[1] ?? '');
    if (!choice) {
      console.error('--library is <material>=<slug>[@<scale>][:90]');
      return 2;
    }
    choices.push(choice);
  }
  if (choices.length > 0 && (finishArg !== 'f4' || !libraryDir)) {
    console.error('--library needs --finish f4 and --library-dir <export>');
    return 2;
  }
  const resolver = libraryDir ? fileLibraryResolver(resolve(libraryDir)) : null;
  const library = resolver ? resolver.resolve(choices) : [];
  const colourRegions: PackColourRegion[] = [];
  const closeUps: number[] = [];
  for (let at = args.indexOf('--colour-region'); at >= 0; at = args.indexOf('--colour-region')) {
    const region = parseColourRegionArg(args.splice(at, 2)[1] ?? '');
    if (!region) {
      console.error('--colour-region is <material>=<photo>:<x0>,<y0>,<x1>,<y1> (whole pixels, x1 > x0, y1 > y0)');
      return 2;
    }
    colourRegions.push(region);
  }
  for (let at = args.indexOf('--close-up'); at >= 0; at = args.indexOf('--close-up')) {
    const photo = Number(args.splice(at, 2)[1]);
    if (!Number.isInteger(photo) || photo < 0) {
      console.error('--close-up is a photo index');
      return 2;
    }
    closeUps.push(photo);
  }
  const packDir = args.length >= 2 ? args[0] : process.env[REFINISH_PACK_ENV];
  const outDir = args.length >= 2 ? args[1] : args[0];
  if (!packDir || !outDir) {
    console.error(`usage: oc27-refinish.ts <pack> <out-dir> [--glb <path>]   (or ${REFINISH_PACK_ENV}=<pack> oc27-refinish.ts <out-dir>)`);
    return 2;
  }
  const pack = readRefinishPack(resolve(packDir), buildGlb ? { buildGlb } : {});
  const result = await refinishPack(pack, finishArg, {
    ...(colourRegions.length > 0 ? { colourRegions } : {}), closeUps,
    ...(library.length > 0 ? { library } : {}), ...(resolver ? { libraryVersion: resolver.libraryVersion } : {}),
  });
  mkdirSync(resolve(outDir), { recursive: true });
  writeFileSync(join(resolve(outDir), 'build.glb'), result.glb);
  writeFileSync(join(resolve(outDir), 'finish-report.json'), `${JSON.stringify({ report: result.report, stored: pack.storedReport }, null, 2)}\n`);
  const match = pack.expectedBuildSha === null ? null : result.sha256 === pack.expectedBuildSha;
  console.log(JSON.stringify({
    run: pack.runId, promptVersion: pack.promptVersion, finish: finishArg, buildGlb: pack.buildGlb, declared: pack.declared,
    swatches: result.input.swatches.map((s) => ({ material: s.material, photo: s.photo !== null, minEdge: s.minEdge ?? null })),
    colourRegions: (result.input.colourRegions ?? []).map((r) => ({ material: r.material, photo: r.index, ...r.region, read: r.photo !== null, closeUp: r.closeUp === true })),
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
