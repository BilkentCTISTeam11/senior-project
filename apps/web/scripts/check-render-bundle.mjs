#!/usr/bin/env node
/**
 * S1-04 §4 bundle check: the render code and the denoiser weights are in the built web client only with VITE_RENDER=true.
 * Asserts on dist CONTENT (chunk names are hashed): a `*.tza` asset (the denoiser weights) and a chunk with the tracer-only
 * readback WGSL literal (renderTracer.ts READBACK_WGSL).
 *
 *   node scripts/check-render-bundle.mjs                      # two `nice vite build`s (VITE_RENDER= and =true) into $TMPDIR, then both checks
 *   node scripts/check-render-bundle.mjs --dist <dir> off|on  # only the check, on an existing dist (e.g. copied out of an image)
 *
 * VITE_RENDER is set in the build's process environment on purpose: it wins over the repo-root `.env` (`envDir: '../..'`).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import console from 'node:console';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

const webDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
/** Tracer-only literals: lines of the readback compute shader, kept verbatim inside the template string by the minifier. */
/** The dev-only e2e seam of RenderView.tsx: never in a production build's JS, with or without the flag. */
const DEV_SEAM = '__keyifRenderStub';
const TRACER_LITERALS = ['textureLoad(src, vec2i(gid.xy), 0)', 'var<storage, read_write> dst : array<vec4f>'];

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

/** What the dist holds: the weights assets and the chunks containing each tracer literal. */
function inspectDist(dist) {
  const all = files(dist);
  const tza = all.filter((path) => path.endsWith('.tza'));
  const scripts = all.filter((path) => path.endsWith('.js'));
  const literalHits = Object.fromEntries(
    TRACER_LITERALS.map((literal) => [literal, scripts.filter((path) => readFileSync(path, 'utf8').includes(literal)).map((path) => path.slice(dist.length + 1))]),
  );
  const stubHits = scripts.filter((path) => readFileSync(path, 'utf8').includes(DEV_SEAM)).map((path) => path.slice(dist.length + 1));
  return { tza: tza.map((path) => path.slice(dist.length + 1)), scripts: scripts.length, literalHits, stubHits };
}

/** Throws with the reason when the dist does not match `expect`. */
function assertDist(dist, expect) {
  const found = inspectDist(dist);
  const problems = [];
  if (found.scripts === 0) problems.push('no .js files at all (not a web dist?)');
  for (const [literal, hits] of Object.entries(found.literalHits)) {
    if (expect === 'on' && hits.length === 0) problems.push(`tracer literal missing: ${literal}`);
    if (expect === 'off' && hits.length > 0) problems.push(`tracer literal present in ${hits.join(', ')}: ${literal}`);
  }
  if (found.stubHits.length > 0) problems.push(`dev seam ${DEV_SEAM} present in ${found.stubHits.join(', ')}`);
  if (expect === 'on' && found.tza.length === 0) problems.push('no *.tza denoiser weights');
  if (expect === 'off' && found.tza.length > 0) problems.push(`denoiser weights present: ${found.tza.join(', ')}`);
  const summary = `${expect}: ${found.scripts} js files, tza=[${found.tza.join(', ')}], literal chunks=${JSON.stringify(found.literalHits)}, ${DEV_SEAM} in js=${found.stubHits.length}`;
  if (problems.length) throw new Error(`${dist} (${summary}):\n  ${problems.join('\n  ')}`);
  return summary;
}

function build(outDir, flag) {
  const result = spawnSync('nice', ['-n', '10', 'pnpm', 'exec', 'vite', 'build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'warn'], {
    cwd: webDir,
    stdio: 'inherit',
    env: { ...process.env, VITE_RENDER: flag },
  });
  if (result.status !== 0) throw new Error(`vite build with VITE_RENDER=${flag} failed (${result.status})`);
}

const args = process.argv.slice(2);
if (args[0] === '--dist') {
  const [, dist, expect] = args;
  if (!dist || (expect !== 'on' && expect !== 'off')) throw new Error('usage: --dist <dir> off|on');
  console.log(assertDist(resolve(dist), expect));
} else {
  const root = mkdtempSync(join(tmpdir(), 'render-bundle-'));
  try {
    for (const [flag, expect] of [['', 'off'], ['true', 'on']]) {
      const out = join(root, expect);
      build(out, flag);
      console.log(`VITE_RENDER=${flag} -> ${assertDist(out, expect)}`);
    }
    console.log('render bundle check: ok');
  } finally {
    if (!args.includes('--keep')) rmSync(root, { recursive: true, force: true });
  }
}
