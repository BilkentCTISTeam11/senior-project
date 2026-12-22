/**
 * OC-27 step 0.3, the worker half of the offline re-finish: the render job's own steps on a version's build.glb
 * (`photo-model-jobs.ts`: `readGlb` → `normalizeGlb` → `writeGlb`), then optionally the six DETAILED views
 * (`renderPhotoModelViews(glb, declared, signal, 'DETAILED')`) and a pixel comparison with the views the run stored.
 * No AI call, no database, no storage. The API half (FINISH) is `apps/api/scripts/oc27-refinish.ts`.
 *
 *   pnpm --filter @keyif/worker exec tsx scripts/oc27-refinish-glb.ts <build.glb> <out-dir> --pack <pack> [--render]
 *   pnpm --filter @keyif/worker exec tsx scripts/oc27-refinish-glb.ts <build.glb> <out-dir> --size 0.77,0.70,0.78 [--expect <sha256>] [--render]
 *
 * `--pack` reads the declared size and the expected GLB sha256 (`validation.sha256`) from the pack's `summary.json`, and
 * compares a render with the pack's `final/<sha>-<view>.png`. `--render` uses the worker's Blender settings from the
 * environment (BLENDER_MODE, BLENDER_DOCKER_IMAGE, ...); for example BLENDER_MODE=docker
 * BLENDER_DOCKER_IMAGE=renoda/blender:<tag>. The other settings the worker's config requires are filled with inert
 * placeholders when unset (nothing here reaches a database or a bucket).
 * `--light <today|mild|strong|balanced>[+room]` (with `--render`) renders an OC-30 step 3 light candidate instead of today's look.
 * `--views <dir>` compares `<dir>/<view>.png` (rendered elsewhere) with the stored views instead of rendering.
 * Writes `<out-dir>/model.glb` and, with `--render`, `<out-dir>/<view>.png`. Keep `<out-dir>` outside git.
 * Exit 0 when every check made matched, 1 when one did not, 2 on bad input.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const PLACEHOLDERS: Record<string, string> = {
  DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:1/unused',
  S3_ENDPOINT: 'http://127.0.0.1:1',
  S3_BUCKET: 'unused',
  S3_ACCESS_KEY_ID: 'unused',
  S3_SECRET_ACCESS_KEY: 'unused',
  ASSET_PUBLIC_URL: 'http://127.0.0.1:1/unused',
};

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function runDirOf(dir: string): string {
  if (existsSync(join(dir, 'summary.json'))) return dir;
  const runs = join(dir, 'runs');
  const entries = existsSync(runs) ? readdirSync(runs).filter((name) => statSync(join(runs, name)).isDirectory()) : [];
  if (entries.length !== 1) throw new Error(`${dir}: no summary.json, and not exactly one runs/<id>/ folder`);
  return join(runs, entries[0]!);
}

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args.splice(at, 2)[1] : undefined;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const render = args.includes('--render');
  if (render) args.splice(args.indexOf('--render'), 1);
  const viewsDir = option(args, '--views');
  const lightAsked = args.includes('--light');
  const light = option(args, '--light');
  const packArg = option(args, '--pack');
  const sizeArg = option(args, '--size');
  let expected = option(args, '--expect') ?? null;
  const [input, outDir] = args;
  if (!input || !outDir || (!packArg && !sizeArg) || (lightAsked && (!light || !render || viewsDir))) {
    console.error('usage: oc27-refinish-glb.ts <build.glb> <out-dir> (--pack <pack> | --size w,d,h [--expect <sha256>]) [--render [--light <candidate>] | --views <dir>]');
    return 2;
  }
  let declared: { width: number; depth: number; height: number };
  let storedViews: string | null = null;
  if (packArg) {
    const runDir = runDirOf(resolve(packArg));
    const summary = JSON.parse(readFileSync(join(runDir, 'summary.json'), 'utf8')) as { versions: { n: number; validation?: { declared?: typeof declared; sha256?: string } }[] };
    const version = [...summary.versions].sort((a, b) => a.n - b.n)[0];
    if (!version?.validation?.declared) throw new Error(`${runDir}: no declared size in the version's validation`);
    declared = version.validation.declared;
    expected ??= version.validation.sha256 ?? null;
    storedViews = join(runDir, 'final');
  } else {
    const [width, depth, height] = sizeArg!.split(',').map(Number);
    declared = { width: width!, depth: depth!, height: height! };
  }

  for (const [key, value] of Object.entries(PLACEHOLDERS)) process.env[key] ??= value;
  const { readGlb, normalizeGlb, writeGlb } = await import('../src/glb.js');

  const doc = await normalizeGlb(await readGlb(readFileSync(resolve(input))));
  const glb = await writeGlb(doc);
  const out = resolve(outDir);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'model.glb'), glb);
  const sha = sha256(glb);
  const match = expected === null ? null : sha === expected;
  const result: Record<string, unknown> = { input: resolve(input), declared, bytes: glb.length, sha256: sha, expected, match };

  let viewsOk = true;
  if (render || viewsDir) {
    let views: Record<string, Buffer>;
    if (viewsDir) {
      // Views rendered outside this script (for example `render.py` run by hand in the Blender image): compared only.
      const { VIEW_NAMES } = await import('@keyif/photo-model');
      views = Object.fromEntries(VIEW_NAMES.map((view) => [view, readFileSync(join(resolve(viewsDir), `${view}.png`))]));
      result.render = { from: resolve(viewsDir) };
    } else {
      const { config } = await import('../src/config.js');
      const { PHOTO_MODEL_LIGHT_CANDIDATES, renderPhotoModelViews } = await import('../src/photo-model-render.js');
      const candidate = PHOTO_MODEL_LIGHT_CANDIDATES.flatMap((name) => [name, `${name}+room`] as const).find((name) => name === light);
      if (light !== undefined && candidate === undefined) throw new Error(`unknown light: ${light}`);
      const started = Date.now();
      views = await renderPhotoModelViews(glb, declared, undefined, 'DETAILED', candidate);
      result.render = { mode: config.BLENDER_MODE, image: config.BLENDER_MODE === 'docker' ? config.BLENDER_DOCKER_IMAGE : null, light: candidate ?? null, ms: Date.now() - started };
    }
    const sharp = (await import('sharp')).default;
    const compared: Record<string, unknown> = {};
    for (const [view, png] of Object.entries(views)) {
      if (!viewsDir) writeFileSync(join(out, `${view}.png`), png);
      const stored = storedViews ? readdirSync(storedViews).find((name) => name.endsWith(`-${view}.png`)) : undefined;
      if (!stored) { compared[view] = { stored: null }; continue; }
      const storedPng = readFileSync(join(storedViews!, stored));
      const [a, b] = await Promise.all([png, storedPng].map((bytes) => sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
      if (a!.info.width !== b!.info.width || a!.info.height !== b!.info.height) { compared[view] = { sizeDiffers: true }; viewsOk = false; continue; }
      let sum = 0; let max = 0; let differing = 0;
      for (let i = 0; i < a!.data.length; i += 1) {
        const d = Math.abs(a!.data[i]! - b!.data[i]!);
        sum += d; if (d > max) max = d; if (d > 0) differing += 1;
      }
      compared[view] = { identicalPng: sha256(png) === sha256(storedPng), meanAbs: Number((sum / a!.data.length).toFixed(4)), maxAbs: max, differingChannels: differing };
    }
    result.views = compared;
  }
  console.log(JSON.stringify(result, null, 2));
  return match === false || !viewsOk ? 1 : 0;
}

main().then((code) => process.exit(code), (error: unknown) => {
  console.error((error as Error).message);
  process.exit(2);
});
