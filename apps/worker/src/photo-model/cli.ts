/**
 * OC-01 spike CLI (not a product path, never imported by the worker):
 *
 *   pnpm --filter @keyif/worker photo-model prepare <productDir> [--max-edge 1280] [--max 12]
 *   pnpm --filter @keyif/worker photo-model build <productDir> <draft.json> <outDir> [--no-render] [--size 640]
 *        [--samples 48] [--colour stated|sampled] [--front-photo on|off] [--swatch on|off]
 *   pnpm --filter @keyif/worker photo-model score <built.glb> <reference.glb> <width> <depth> <height>
 *   pnpm --filter @keyif/worker photo-model render <model.glb|box> <outDir> <width> <depth> <height> [--size 640]
 *        [--samples 48]      (`box` renders a plain box of that size: the baseline a model must beat)
 *
 * A product directory holds `spec.json`, `photos/` and optionally `video.*`. The last line on stdout is one JSON
 * object; everything else goes to stderr.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildPhotoModel } from './build.js';
import { prepareProduct, readPrepared, readProductSpec } from './prepare.js';
import { buildParametricBox, normalizeGlb, readGlb, writeGlb } from '../glb.js';
import { renderViews, silhouetteScore, VIEW_NAMES } from './render.js';
import { contactSheet } from './sheet.js';

const TMP_ROOT = join(tmpdir(), 'keyif-photo-model');
// Ending this process ends its Blender too, and the work directory is removed: nothing is left running or lying about.
const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => stop.abort(new Error(`stopped by ${signal}`)));

function parse(argv: readonly string[]): { positional: string[]; flags: Map<string, string> } {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) positional.push(arg);
    else if (arg === '--no-render') flags.set('no-render', 'true');
    else flags.set(arg.slice(2), argv[++i] ?? '');
  }
  return { positional, flags };
}

function integer(flags: Map<string, string>, name: string, fallback: number, low: number, high: number): number {
  const raw = flags.get(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < low || value > high) throw new Error(`--${name} must be an integer in ${low}..${high}`);
  return value;
}

function choice<T extends string>(flags: Map<string, string>, name: string, values: readonly T[]): T {
  const raw = flags.get(name) ?? values[0]!;
  if (!(values as readonly string[]).includes(raw)) throw new Error(`--${name} must be one of ${values.join(', ')}`);
  return raw as T;
}

async function main(): Promise<unknown> {
  const [command, ...rest] = process.argv.slice(2);
  const { positional, flags } = parse(rest);
  if (command === 'prepare' && positional.length === 1) {
    const dir = resolve(positional[0]!);
    await readProductSpec(dir);
    const images = await prepareProduct(dir, {
      maxEdge: integer(flags, 'max-edge', 1280, 256, 2576),
      max: integer(flags, 'max', 12, 1, 12),
    });
    return { command, images };
  }
  if (command === 'build' && positional.length === 3) {
    const [productDir, draftPath, outDir] = positional.map((p) => resolve(p)) as [string, string, string];
    const spec = await readProductSpec(productDir);
    const { images } = await readPrepared(productDir);
    const draft: unknown = JSON.parse(await readFile(draftPath, 'utf8'));
    const out = await buildPhotoModel(draft, { width: spec.width, depth: spec.depth, height: spec.height }, images, {
      colour: choice(flags, 'colour', ['stated', 'sampled'] as const),
      frontPhoto: choice(flags, 'front-photo', ['on', 'off'] as const) === 'on',
      swatch: choice(flags, 'swatch', ['on', 'off'] as const) === 'on',
      render: flags.has('no-render')
        ? null
        : { tmpRoot: TMP_ROOT, sizePx: integer(flags, 'size', 640, 128, 2048), samples: integer(flags, 'samples', 48, 1, 512), signal: stop.signal },
    });
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, 'build.json'), `${JSON.stringify(out.report, null, 2)}\n`);
    if (out.blueprint) await writeFile(join(outDir, 'blueprint.json'), `${JSON.stringify(out.blueprint, null, 2)}\n`);
    if (out.glb) await writeFile(join(outDir, 'model.glb'), out.glb);
    for (const [view, png] of Object.entries(out.renders)) await writeFile(join(outDir, `${view}.png`), png);
    if (out.sheet) await writeFile(join(outDir, 'sheet.jpg'), out.sheet);
    if (out.renderSheet) await writeFile(join(outDir, 'renders.jpg'), out.renderSheet);
    return { command, outDir, ...out.report };
  }
  if (command === 'score' && positional.length === 5) {
    const [built, reference] = positional.slice(0, 2).map((p) => resolve(p)) as [string, string];
    const [width, depth, height] = positional.slice(2).map(Number) as [number, number, number];
    if (![width, depth, height].every((value) => Number.isFinite(value) && value > 0)) throw new Error('width, depth and height must be positive');
    const score = await silhouetteScore(await readFile(built), await readFile(reference), { width, depth, height }, { tmpRoot: TMP_ROOT, sizePx: 256, signal: stop.signal });
    return { command, ...score };
  }
  if (command === 'render' && positional.length === 5) {
    const [source, outDir] = [positional[0]!, resolve(positional[1]!)];
    const [width, depth, height] = positional.slice(2).map(Number) as [number, number, number];
    if (![width, depth, height].every((value) => Number.isFinite(value) && value > 0)) throw new Error('width, depth and height must be positive');
    const size = { width, depth, height };
    const raw = source === 'box' ? await buildParametricBox(size) : await readFile(resolve(source));
    const glb = await writeGlb(await normalizeGlb(await readGlb(raw)));
    const renders = await renderViews(glb, size, {
      tmpRoot: TMP_ROOT,
      sizePx: integer(flags, 'size', 640, 128, 2048),
      samples: integer(flags, 'samples', 48, 1, 512),
      signal: stop.signal,
    });
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, 'model.glb'), glb);
    for (const view of VIEW_NAMES) await writeFile(join(outDir, `${view}.png`), renders[view]);
    await writeFile(join(outDir, 'renders.jpg'), await contactSheet([VIEW_NAMES.map((view) => renders[view])]));
    return { command, outDir, bytes: glb.length };
  }
  throw new Error('Usage: photo-model prepare | build | score | render (see the header of cli.ts)');
}

main().then(
  (result) => {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
