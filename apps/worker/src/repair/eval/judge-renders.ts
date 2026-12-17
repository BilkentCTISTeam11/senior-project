/**
 * OC-08 08b-0 (not a product path, never imported by the worker): the six review views of a scan, as production
 * renders them for the admin and the judge, at a size of choice, so the judge can be measured at 256 and at 512 px.
 *
 *   node --import tsx src/repair/eval/judge-renders.ts <out-dir> <sizes> <before.glb> [<after.glb>]
 *
 * `sizes` is a comma list (for example `256,512`). With one model it is a scan root: its views are framed by its own
 * analysed bounds, as `scanCheckpoint` does. With two it is a repair child: both are framed by the union of their
 * bounds, as `processRepair` does, so that before and after line up. Each model goes through `normalizeGlb` first, as
 * the pipeline's stored input and repaired output have. Writes `<out-dir>/before-<size>/<view>.png` and, for a child,
 * `<out-dir>/after-<size>/<view>.png`. The last line on stdout is one JSON object; everything else goes to stderr.
 *
 * The camera code is production's `render.py`, unchanged but for its optional size argument (default 256).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runBlenderLocal } from '../../blender/runner.js';
import { normalizeGlb, readGlb, writeGlb } from '../../glb.js';
import { boundsSchema, VIEWS, type AnalysisReport } from '../contracts.js';
import { analyseLocal } from './harness.js';

type Bounds = AnalysisReport['bounds'];

const TMP_ROOT = join(tmpdir(), 'keyif-judge-renders');
const SIZES = new Set([256, 384, 512, 768, 1024]);
const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => stop.abort(new Error(`stopped by ${signal}`)));

/** The union of two frames, exactly as `processRepair` builds the common frame of a child's before and after. */
function commonFrame(before: Bounds, after: Bounds): Bounds {
  const min = before.min.map((v, i) => Math.min(v, after.min[i]!)) as Bounds['min'];
  const max = before.max.map((v, i) => Math.max(v, after.max[i]!)) as Bounds['max'];
  return boundsSchema.parse({ min, max, width: max[0] - min[0], height: max[1] - min[1], depth: max[2] - min[2] });
}

/** The six views of `glb` in `frame`, at `size` px, by production's render.py. */
async function renderAt(glb: Buffer, frame: Bounds, size: number): Promise<Record<string, Buffer>> {
  const script = await readFile(new URL('../render.py', import.meta.url), 'utf8');
  // render.py reads `-- <src> <destination> <bounds> [size]` and writes each view next to the destination.
  const prelude = `import sys, os\n_work = sys.argv[sys.argv.index('--') + 1]\nsys.argv = sys.argv[:sys.argv.index('--') + 1] + [os.path.join(_work, 'model.glb'), os.path.join(_work, 'front.png'), open(os.path.join(_work, 'frame.json')).read(), '${size}']\n`;
  return runBlenderLocal({
    tmpRoot: TMP_ROOT,
    script: prelude + script,
    inputs: { 'model.glb': glb, 'frame.json': Buffer.from(JSON.stringify(boundsSchema.parse(frame))) },
    outputs: VIEWS.map((view) => `${view}.png`),
    timeoutMs: 600_000,
    signal: stop.signal,
  });
}

/** Width and height from a PNG's IHDR, without decoding it. */
const pngSize = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

async function main(): Promise<unknown> {
  const [outArg, sizesArg, beforeArg, afterArg, ...rest] = process.argv.slice(2);
  if (!outArg || !sizesArg || !beforeArg || rest.length > 0) throw new Error('usage: judge-renders <out-dir> <sizes> <before.glb> [<after.glb>]');
  const sizes = sizesArg.split(',').map((value) => Number(value.trim()));
  if (sizes.length === 0 || sizes.some((size) => !SIZES.has(size))) throw new Error(`sizes must be a comma list of ${[...SIZES].join(', ')}`);
  const outDir = resolve(outArg);
  const run = { tmpRoot: TMP_ROOT, signal: stop.signal };
  const normalized = async (path: string) => writeGlb(await normalizeGlb(await readGlb(await readFile(resolve(path)))));

  const models: { phase: 'before' | 'after'; glb: Buffer }[] = [{ phase: 'before', glb: await normalized(beforeArg) }];
  if (afterArg) models.push({ phase: 'after', glb: await normalized(afterArg) });
  const bounds = [];
  for (const model of models) bounds.push((await analyseLocal(model.glb, run)).bounds);
  const frame = bounds.length === 2 ? commonFrame(bounds[0]!, bounds[1]!) : bounds[0]!;

  const written: Record<string, { width: number; height: number }> = {};
  for (const size of sizes) {
    for (const model of models) {
      stop.signal.throwIfAborted();
      const views = await renderAt(model.glb, frame, size);
      const dir = join(outDir, `${model.phase}-${size}`);
      await mkdir(dir, { recursive: true });
      for (const view of VIEWS) {
        const png = views[`${view}.png`]!;
        const actual = pngSize(png);
        if (actual.width !== size || actual.height !== size) throw new Error(`${model.phase} ${view} came out ${actual.width} x ${actual.height}, not ${size}`);
        await writeFile(join(dir, `${view}.png`), png);
        written[`${model.phase}-${size}/${view}.png`] = actual;
      }
      process.stderr.write(`${model.phase} at ${size} px: done\n`);
    }
  }
  return { outDir, kind: models.length === 2 ? 'CHILD' : 'ROOT', frame, files: Object.keys(written).length };
}

main().then(
  (result) => process.stdout.write(`${JSON.stringify(result)}\n`),
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
