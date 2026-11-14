/**
 * OC-01 spike CLI (not a product path, never imported by the worker):
 *
 *   pnpm --filter @keyif/worker photo-model prepare <productDir> [--max-edge 1280] [--max 12]
 *   pnpm --filter @keyif/worker photo-model build <productDir> <draft.json> <outDir> [--no-render] [--size 640]
 *        [--samples 48] [--colour stated|sampled] [--front-photo on|off] [--swatch on|off] [--closeups <file.json>]
 *   pnpm --filter @keyif/worker photo-model score <built.glb> <reference.glb> <width> <depth> <height>
 *   pnpm --filter @keyif/worker photo-model render <model.glb|box> <outDir> <width> <depth> <height> [--size 640]
 *        [--samples 48] [--closeups <file.json>] [--build-report <build.json>]
 *        (`box` renders a plain box of that size: the baseline a model must beat)
 *   pnpm --filter @keyif/worker photo-model looks <productDir> <rendersDir> <outDir>
 *   pnpm --filter @keyif/worker photo-model scan <scan.glb> <width> <depth> <height> <outDir> [--yaw deg]
 *        [--slice-top metres] [--slices mm,mm,...]
 *        (OC-11, OC-10a part 3a: a poor scan read as a measurement: `scan-measure.json` with its yaw-free size
 *        verdict, whether its turn is trusted, and its feet and slices in the blueprint's millimetres, and
 *        `scan-aligned.glb`, the scan turned and normalised as measured; see `scan-measure.ts`. Slices are cut every
 *        40 mm up to `--slice-top` (default 0.44 m), or at exactly the heights of `--slices`. Only a GLB: another
 *        raw format is converted by the worker (`../photo-model-scan.ts`), which this tooling may not import.)
 *
 * A product directory holds `spec.json`, `photos/` and optionally `video.*` and `looks.json`. The last line on stdout
 * is one JSON object; everything else goes to stderr.
 *
 * `--closeups` names a JSON list of at most eight rectangles on the front, the left side or the back of the model, in
 * the draft's millimetres: `[{ "id": "band", "view": "front", "x": { "min": 0, "max": 344 }, "y": { "min": 780, "max": 1000 } }]`.
 * Each is rendered from straight in front of its side to `closeup-<id>.png` (see `closeups.ts` for what x means per view). `build` knows how far normalising moved
 * the model and aims the cameras accordingly. `render` is given a finished file and cannot know: it takes the
 * declared box as centred on the model and standing on the floor, unless `--build-report` names the `build.json` that
 * was written with that model, whose bounds say how far it was moved.
 *
 * `looks` reads `<productDir>/looks.json` and writes `look-<id>.jpg` (photo crop beside `closeup-<id>.png` from
 * rendersDir) and `sheet-renders.jpg` (the six overall renders) into outDir (see `looks.ts`).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildPhotoModel } from './build.js';
import { closeupFrame, normaliseShift, NO_SHIFT, parseCloseups, type Closeup } from './closeups.js';
import { composeLooks } from './looks.js';
import { prepareProduct, readPrepared, readProductSpec } from './prepare.js';
import { buildParametricBox, normalizeGlb, readGlb, writeGlb } from '../glb.js';
import { renderViewsAndCloseups, silhouetteScore, VIEW_NAMES } from './render.js';
import { measureScan } from './scan-measure.js';
import { formatOfFileName, NO_CONVERTERS, readScanSource } from './scan-source.js';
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

/** The regions of `--closeups`, checked against the declared size; none when the flag is absent. */
async function closeupsOf(flags: Map<string, string>, size: { width: number; depth: number; height: number }): Promise<Closeup[]> {
  const path = flags.get('closeups');
  if (path === undefined) return [];
  if (!path) throw new Error('--closeups needs a file');
  return parseCloseups(JSON.parse(await readFile(resolve(path), 'utf8')), size);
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
    const size = { width: spec.width, depth: spec.depth, height: spec.height };
    const closeups = await closeupsOf(flags, size);
    if (closeups.length > 0 && flags.has('no-render')) throw new Error('--closeups cannot be combined with --no-render');
    const out = await buildPhotoModel(draft, size, images, {
      colour: choice(flags, 'colour', ['stated', 'sampled'] as const),
      frontPhoto: choice(flags, 'front-photo', ['on', 'off'] as const) === 'on',
      swatch: choice(flags, 'swatch', ['on', 'off'] as const) === 'on',
      render: flags.has('no-render')
        ? null
        : { tmpRoot: TMP_ROOT, sizePx: integer(flags, 'size', 640, 128, 2048), samples: integer(flags, 'samples', 48, 1, 512), signal: stop.signal, closeups },
    });
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, 'build.json'), `${JSON.stringify(out.report, null, 2)}\n`);
    if (out.blueprint) await writeFile(join(outDir, 'blueprint.json'), `${JSON.stringify(out.blueprint, null, 2)}\n`);
    if (out.glb) await writeFile(join(outDir, 'model.glb'), out.glb);
    for (const [view, png] of Object.entries(out.renders)) await writeFile(join(outDir, `${view}.png`), png);
    for (const [id, png] of Object.entries(out.closeups)) await writeFile(join(outDir, `closeup-${id}.png`), png);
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
    const closeups = await closeupsOf(flags, size);
    // How far the model was moved when it was normalised: known only from the report of the build that wrote it.
    const reportPath = flags.get('build-report');
    const bounds = reportPath ? (JSON.parse(await readFile(resolve(reportPath), 'utf8')) as { bounds?: { min?: unknown; max?: unknown } | null }).bounds : null;
    const triple = (value: unknown): value is number[] => Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number' && Number.isFinite(item));
    if (reportPath !== undefined && !(bounds && triple(bounds.min) && triple(bounds.max))) throw new Error('--build-report has no bounds: give the build.json written beside the model');
    const shift = bounds && triple(bounds.min) && triple(bounds.max) ? normaliseShift({ min: bounds.min, max: bounds.max }) : NO_SHIFT;
    const frames = closeups.map((closeup) => closeupFrame(closeup, size, shift));
    const raw = source === 'box' ? await buildParametricBox(size) : await readFile(resolve(source));
    const glb = await writeGlb(await normalizeGlb(await readGlb(raw)));
    const { views: renders, closeups: closeupPngs } = await renderViewsAndCloseups(glb, size, frames, {
      tmpRoot: TMP_ROOT,
      sizePx: integer(flags, 'size', 640, 128, 2048),
      samples: integer(flags, 'samples', 48, 1, 512),
      signal: stop.signal,
    });
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, 'model.glb'), glb);
    for (const view of VIEW_NAMES) await writeFile(join(outDir, `${view}.png`), renders[view]);
    for (const [i, closeup] of closeups.entries()) await writeFile(join(outDir, `closeup-${closeup.id}.png`), closeupPngs[i]!);
    await writeFile(join(outDir, 'renders.jpg'), await contactSheet([VIEW_NAMES.map((view) => renders[view])]));
    return {
      command,
      outDir,
      bytes: glb.length,
      closeups: closeups.map((closeup, i) => ({ id: closeup.id, widthPx: frames[i]!.widthPx, heightPx: frames[i]!.heightPx, shown: frames[i]!.shown })),
      closeupOrigin: closeups.length === 0 ? null : reportPath ? 'build-report' : 'assumed-centred',
    };
  }
  if (command === 'looks' && positional.length === 3) {
    const [productDir, rendersDir, outDir] = positional.map((p) => resolve(p)) as [string, string, string];
    const spec = await readProductSpec(productDir);
    return { command, outDir, ...(await composeLooks(productDir, rendersDir, outDir, { width: spec.width, depth: spec.depth, height: spec.height })) };
  }
  if (command === 'scan' && positional.length === 5) {
    const source = resolve(positional[0]!);
    const [width, depth, height] = positional.slice(1, 4).map(Number) as [number, number, number];
    const outDir = resolve(positional[4]!);
    if (![width, depth, height].every((value) => Number.isFinite(value) && value > 0)) throw new Error('width, depth and height must be positive');
    const yawRaw = flags.get('yaw');
    const yawDeg = yawRaw === undefined ? undefined : Number(yawRaw);
    if (yawDeg !== undefined && !Number.isFinite(yawDeg)) throw new Error('--yaw must be a number of degrees');
    const format = formatOfFileName(source) ?? 'GLB';
    if (format !== 'GLB') throw new Error(`photo-model scan reads a GLB; a ${format} is converted by the worker (src/photo-model-scan.ts)`);
    if (flags.has('slices') && flags.has('slice-top')) throw new Error('give --slices or --slice-top, not both');
    const sliceTop = flags.has('slice-top') ? Number(flags.get('slice-top')) : undefined;
    if (sliceTop !== undefined && !(Number.isFinite(sliceTop) && sliceTop >= 0 && sliceTop <= 3)) throw new Error('--slice-top must be metres in 0..3');
    const sliceHeights = flags.has('slices') ? flags.get('slices')!.split(',').filter((item) => item.trim() !== '').map((item) => Number(item) / 1000) : undefined;
    const scan = await readScanSource(await readFile(source), format, NO_CONVERTERS);
    if (!scan.ok) throw new Error(`${scan.code}: ${scan.message}`);
    const { doc } = scan;
    const { measure } = measureScan(scan.triangles, { width, depth, height }, {
      ...(yawDeg === undefined ? {} : { yawDeg }),
      ...(sliceTop === undefined ? {} : { sliceTop }),
      ...(sliceHeights === undefined ? {} : { sliceHeights }),
    });
    // The same turn on the file itself, normalised again: the scan as it was measured, for looking at.
    const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0]!;
    const pivot = doc.createNode('keyif-scan-yaw');
    for (const child of scene.listChildren()) {
      scene.removeChild(child);
      pivot.addChild(child);
    }
    const half = (measure.alignment.yawDeg * Math.PI) / 360;
    pivot.setRotation([0, Math.sin(half), 0, Math.cos(half)]);
    scene.addChild(pivot);
    const aligned = await writeGlb(await normalizeGlb(doc));
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, 'scan-measure.json'), `${JSON.stringify(measure, null, 2)}\n`);
    await writeFile(join(outDir, 'scan-aligned.glb'), aligned);
    return { command, outDir, alignment: measure.alignment, scanSize: measure.scanSize, footprint: measure.footprint, size: measure.size, landmarksUsable: measure.landmarksUsable, landmarksBlockedBy: measure.landmarksBlockedBy, stray: measure.stray, feet: measure.feet.length, bases: measure.bases.length, slices: measure.slices.map((slice) => slice.clusters.length) };
  }
  throw new Error('Usage: photo-model prepare | build | score | render | looks | scan (see the header of cli.ts)');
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
