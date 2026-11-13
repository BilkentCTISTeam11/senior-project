/**
 * OC-07 07a evaluation CLI (not a product path, never imported by the worker):
 *
 *   pnpm --filter @keyif/worker repair-eval <data-dir> <out-dir> [--arc 180,245,270] [--yaw 0] [--products a,b] [--sheets]
 *
 * Every folder of `<data-dir>` with `reference.glb` and `spec.json` is a product. For each product and arc the complete
 * model is cut down to what cameras on that arc see, repaired as production does today, and compared with the complete
 * model. Writes `eval.json` and `eval.md`; with `--sheets` also renders of the ground truth, the partial scan and the
 * repair. The last line on stdout is one JSON object; everything else goes to stderr.
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { normalizeGlb, readGlb, writeGlb } from '../../glb.js';
import { readProductSpec } from '../../photo-model/prepare.js';
import { renderViews, VIEW_NAMES } from '../../photo-model/render.js';
import { contactSheet } from '../../photo-model/sheet.js';
import { runCase, type EvalCase } from './harness.js';
import { evalTable, parseEvalArgs } from './table.js';

const TMP_ROOT = join(tmpdir(), 'keyif-repair-eval');
const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => stop.abort(new Error(`stopped by ${signal}`)));

async function main(): Promise<unknown> {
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
        const out = await runCase(product, model, arc, args.yaw, run);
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
