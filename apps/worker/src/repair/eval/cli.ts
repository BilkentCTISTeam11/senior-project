/**
 * OC-07 07a evaluation CLI (not a product path, never imported by the worker):
 *
 *   pnpm --filter @keyif/worker repair-eval <data-dir> <out-dir> [--arc 180,245,270] [--yaw 0] [--products a,b] [--sheets]
 *   pnpm --filter @keyif/worker repair-eval scan <scan.glb> <out-dir> <width> <depth> <height>
 *
 * Every folder of `<data-dir>` with `reference.glb` and `spec.json` is a product. For each product and arc the complete
 * model is cut down to what cameras on that arc see, repaired as production does today, and compared with the complete
 * model. Writes `eval.json` and `eval.md`; with `--sheets` also renders of the ground truth, the partial scan and the
 * repair.
 *
 * `scan` runs the v2 repair on one real scan (there is no ground truth to compare with): the scan is scaled to the
 * declared height first, because a reconstruction made without the phone's depth data has no scale. Writes the scaled
 * scan, the repaired model, `scan.json` and a before/after sheet.
 *
 * The last line on stdout is one JSON object; everything else goes to stderr.
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inspectGlb, normalizeGlb, readGlb, writeGlb } from '../../glb.js';
import { readProductSpec } from '../../photo-model/prepare.js';
import { renderViews, VIEW_NAMES } from '../../photo-model/render.js';
import { contactSheet } from '../../photo-model/sheet.js';
import { repairV2, runCase, type EvalCase } from './harness.js';
import { evalTable, parseEvalArgs } from './table.js';

const TMP_ROOT = join(tmpdir(), 'keyif-repair-eval');
const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => stop.abort(new Error(`stopped by ${signal}`)));

const degrees = (radians: number) => Math.round((radians * 1800) / Math.PI) / 10;

async function scan(argv: readonly string[]): Promise<unknown> {
  if (argv.length !== 5) throw new Error('usage: repair-eval scan <scan.glb> <out-dir> <width> <depth> <height>');
  const [width, depth, height] = argv.slice(2).map(Number) as [number, number, number];
  if (![width, depth, height].every((value) => Number.isFinite(value) && value > 0)) throw new Error('width, depth and height must be positive');
  const declared = { width, depth, height };
  const outDir = resolve(argv[1]!);
  const run = { tmpRoot: TMP_ROOT, signal: stop.signal };
  const doc = await readGlb(await readFile(resolve(argv[0]!)));
  const scale = height / (await inspectGlb(doc)).size.height;
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  if (!scene) throw new Error('the scan has no scene');
  const pivot = doc.createNode('declared-height').setScale([scale, scale, scale]);
  for (const child of scene.listChildren()) {
    scene.removeChild(child);
    pivot.addChild(child);
  }
  scene.addChild(pivot);
  const scaled = await writeGlb(await normalizeGlb(doc));
  const started = Date.now();
  const ran = await repairV2(scaled, declared, run);
  const { analysed, after } = ran;
  const summary = {
    scale,
    seconds: (Date.now() - started) / 1000,
    scan: { triangles: analysed.triangleCount, boundaryEdges: analysed.boundaryEdgeCount, loops: analysed.loops.length, branched: analysed.branchedBoundaryCount, nonManifold: analysed.nonManifoldEdgeCount },
    alignment: analysed.alignment && { ...analysed.alignment, yawDegrees: degrees(analysed.alignment.yaw) },
    openBack: analysed.openBack,
    unsupported: analysed.unsupported,
    operations: ran.metrics?.operations ?? analysed.operations,
    skipReasons: analysed.skipReasons.map((reason) => reason.code),
    warnings: ran.metrics?.warnings ?? [],
    newFaces: ran.metrics?.newFaceCount ?? 0,
    rejection: ran.rejection,
    repaired: after && { boundaryEdges: after.boundaryEdgeCount, loops: after.loops.length, size: [after.bounds.width, after.bounds.depth, after.bounds.height], yawDegrees: after.alignment ? degrees(after.alignment.yaw) : null },
  };
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'scan-scaled.glb'), scaled);
  await writeFile(join(outDir, 'scan.json'), `${JSON.stringify(summary, null, 2)}\n`);
  const render = (glb: Buffer) => renderViews(glb, declared, { ...run, sizePx: 420, samples: 24 }).then((views) => VIEW_NAMES.map((view) => views[view]));
  const rows = [await render(scaled)];
  if (ran.repaired) {
    await writeFile(join(outDir, 'repaired-v2.glb'), ran.repaired);
    rows.push(await render(await writeGlb(await normalizeGlb(await readGlb(ran.repaired)))));
  }
  await writeFile(join(outDir, 'before-after.jpg'), await contactSheet(rows, 420));
  return { outDir, ...summary };
}

async function main(): Promise<unknown> {
  if (process.argv[2] === 'scan') return scan(process.argv.slice(3));
  const args = parseEvalArgs(process.argv.slice(2));
  const dataDir = resolve(args.dataDir);
  const outDir = resolve(args.outDir);
  const run = { tmpRoot: TMP_ROOT, signal: stop.signal };
  const folders = (await readdir(dataDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && existsSync(join(dataDir, entry.name, 'reference.glb')) && existsSync(join(dataDir, entry.name, 'spec.json')))
    .map((entry) => entry.name)
    .filter((name) => !args.products || args.products.includes(name))
    .sort();
  if (folders.length === 0) throw new Error(`no product folder with reference.glb and spec.json under ${dataDir}`);
  await mkdir(outDir, { recursive: true });
  const cases: EvalCase[] = [];
  const failures: { product: string; arc: number; error: string }[] = [];
  for (const product of folders) {
    const spec = await readProductSpec(join(dataDir, product));
    const size = { width: spec.width, depth: spec.depth, height: spec.height };
    const model = await writeGlb(await normalizeGlb(await readGlb(await readFile(join(dataDir, product, 'reference.glb')))));
    for (const arc of args.arcs) {
      stop.signal.throwIfAborted();
      try {
        const out = await runCase(product, model, arc, args.yaw, run, size);
        cases.push(out.result);
        process.stderr.write(`${product} ${arc}°: ${out.result.candidates.map((c) => `${c.name} ${c.outcome}`).join(', ')}\n`);
        if (args.sheets) {
          const render = (glb: Buffer) => renderViews(glb, size, { ...run, sizePx: 384, samples: 16 }).then((views) => VIEW_NAMES.map((view) => views[view]));
          const rows = [await render(out.skin), await render(out.partial)];
          for (const glb of Object.values(out.repaired)) rows.push(await render(glb));
          await writeFile(join(outDir, `${product}-arc${arc}.jpg`), await contactSheet(rows));
        }
      } catch (error) {
        if (stop.signal.aborted) throw error;
        failures.push({ product, arc, error: (error as Error).message.split('\n')[0]! });
        process.stderr.write(`${product} ${arc}°: FAILED ${(error as Error).message.split('\n')[0]}\n`);
      }
    }
  }
  await writeFile(join(outDir, 'eval.json'), `${JSON.stringify({ arcs: args.arcs, yaw: args.yaw, cases, failures }, null, 2)}\n`);
  await writeFile(join(outDir, 'eval.md'), `${evalTable(cases)}\n`);
  return { outDir, cases: cases.length, failures };
}

main().then(
  (result) => process.stdout.write(`${JSON.stringify(result)}\n`),
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
