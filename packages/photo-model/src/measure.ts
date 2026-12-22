/**
 * OC-10a part 1b — how long one build takes and how much memory it needs, in a thread as the API will run it.
 *
 *   node --expose-gc dist/measure.js [--product <dir>] [--draft <draft.json>] [--size <w,d,h metres>]
 *        [--edge <px>] [--photos <n>] [--runs <n>] [--heap <MB>] [--inline] [--no-cache]
 *   (in the repository: `pnpm --filter @keyif/photo-model build && pnpm --filter @keyif/photo-model measure -- …`)
 *
 * `--product` names a product directory as the worker CLI's `prepare` leaves it (`spec.json`, `prepared/index.json`
 * and its photos); it is only read. Without it the photos are made here (noise, so that they compress like a photo)
 * and the size comes from `--size` or the built-in sample. `--draft` is the model's draft; without it the built-in
 * sample draft is used, which samples, straightens and tiles from photos 0 and 1.
 *
 * `--edge` re-encodes every photo so that its long side has that many pixels (2048 is what a stored photo will have;
 * a product's originals in `photos/` are used when they are there, otherwise the prepared copy is enlarged: the
 * pixels are then softer than a real photo's, the decode costs the same). `--photos` repeats photos up to that
 * number (12 is the largest set): photos no part of the draft reads are still copied into the thread.
 *
 * Reported per run: wall time as the caller sees it (thread start, copy in, build, GLB back), the build's own time
 * inside the thread, CPU time of the process, and the peak resident memory of the whole process while the build
 * ran, sampled every 2 ms from the main thread, beside the resident memory just before. Resident memory is the only
 * honest number here: decoded pixels and libvips' buffers are outside V8's heap. `--inline` builds on the main
 * thread instead (no thread start; the main thread cannot sample, so only the process's high-water mark is given).
 * `--no-cache` turns libvips' operation cache off for the process (`sharp.cache(false)`), to see what it holds.
 * Run many builds (`--runs 50`) to see that memory settles: it must not rise from build to build.
 *
 * The last line on stdout is one JSON object; the table goes to stderr.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { BLUEPRINT_EXAMPLE_SIZE, type BlueprintSize } from '@keyif/scene-engine/blueprint';
import { buildPhotoModelGlb, type PhotoModelBuildOptions, type PhotoModelDraftOutput } from './build.js';
import { STORED_PHOTO_PIXELS } from './photos.js';
import { runPhotoModelBuild } from './run-in-thread.js';
import { RICH_DRAFT } from './sample.js';

const BASE: PhotoModelBuildOptions = { colour: 'sampled', frontPhoto: true, swatch: true };
/** The API's limits (2048 px photos, four held) unless the photos given are larger: then theirs, so that they can be measured at all. */
const optionsFor = (largestPixels: number): PhotoModelBuildOptions => (largestPixels > STORED_PHOTO_PIXELS ? { ...BASE, maxPhotoPixels: largestPixels } : BASE);
const MB = 1024 * 1024;
const mb = (bytes: number) => Math.round((bytes / MB) * 10) / 10;

function flags(argv: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') continue;
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument ${arg}`);
    if (arg === '--inline' || arg === '--no-cache') out.set(arg.slice(2), 'true');
    else out.set(arg.slice(2), argv[++i] ?? '');
  }
  return out;
}

function integer(value: string | undefined, name: string, low: number, high: number): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < low || n > high) throw new Error(`--${name} must be an integer in ${low}..${high}`);
  return n;
}

/** A photo-like JPEG with `edge` pixels on its long side (4:3, upright): blurred noise over a gradient. */
async function syntheticPhoto(edge: number, seed: number): Promise<Buffer> {
  const width = Math.round(edge * 0.75);
  const noise = await sharp({ create: { width, height: edge, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 120 + (seed % 5) * 8, sigma: 28 } } })
    .blur(1.2)
    .jpeg({ quality: 85 })
    .toBuffer();
  return noise;
}

async function toEdge(photo: Buffer, edge: number): Promise<Buffer> {
  return sharp(photo).rotate().resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: false }).jpeg({ quality: 85 }).toBuffer();
}

interface Sample {
  draft: unknown;
  size: BlueprintSize;
  photos: Buffer[];
  from: string;
}

async function sample(options: Map<string, string>): Promise<Sample> {
  const edge = integer(options.get('edge'), 'edge', 256, 4096);
  const count = integer(options.get('photos'), 'photos', 1, 12);
  const draftPath = options.get('draft');
  const draft: unknown = draftPath ? JSON.parse(await readFile(resolve(draftPath), 'utf8')) : RICH_DRAFT;
  let size: BlueprintSize = BLUEPRINT_EXAMPLE_SIZE;
  let photos: Buffer[];
  let from: string;
  const product = options.get('product');
  if (product) {
    const dir = resolve(product);
    const spec = JSON.parse(await readFile(join(dir, 'spec.json'), 'utf8')) as { width: number; depth: number; height: number };
    size = { width: spec.width, depth: spec.depth, height: spec.height };
    const index = JSON.parse(await readFile(join(dir, 'prepared', 'index.json'), 'utf8')) as { file: string; source: string }[];
    photos = [];
    let originals = 0;
    for (const entry of index) {
      const original = join(dir, 'photos', entry.source);
      const useOriginal = edge !== undefined && /^[^/\\]+\.(jpe?g|png|webp)$/i.test(entry.source) && existsSync(original);
      if (useOriginal) originals += 1;
      const bytes = await readFile(useOriginal ? original : join(dir, 'prepared', entry.file));
      photos.push(edge === undefined ? bytes : await toEdge(bytes, edge));
    }
    from = edge === undefined ? 'prepared photos as they are' : `${originals} of ${index.length} photos from the originals, the rest from prepared copies, at ${edge} px`;
  } else {
    const made = edge ?? 2048;
    photos = await Promise.all(Array.from({ length: Math.min(count ?? 2, 4) }, (_, i) => syntheticPhoto(made, i)));
    from = `photos made here at ${made} px`;
  }
  const sizeFlag = options.get('size');
  if (sizeFlag) {
    const [width, depth, height] = sizeFlag.split(',').map(Number);
    if (![width, depth, height].every((value) => value !== undefined && Number.isFinite(value) && value > 0)) throw new Error('--size must be width,depth,height in metres');
    size = { width: width!, depth: depth!, height: height! };
  }
  // Up to `--photos`: the extra ones are copies, read by no part of the draft, as most photos of a set are.
  for (let i = 0; count !== undefined && photos.length < count; i++) photos.push(photos[i % photos.length]!);
  return { draft, size, photos, from };
}

interface Run {
  wallMs: number;
  buildMs: number;
  cpuMs: number;
  rssBeforeMb: number;
  rssPeakMb: number | null;
}

const collect = () => (globalThis as { gc?: () => void }).gc?.();

async function once(input: Sample, options: PhotoModelBuildOptions, inline: boolean, heapMb: number | undefined): Promise<{ run: Run; output: PhotoModelDraftOutput }> {
  collect();
  const rssBefore = process.memoryUsage.rss();
  let peak = rssBefore;
  const sampler = inline ? null : setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 2);
  const cpu = process.cpuUsage();
  const started = performance.now();
  try {
    const request = { draft: input.draft, size: input.size, photos: input.photos, options };
    const output = inline
      ? await buildPhotoModelGlb(request.draft, request.size, request.photos, request.options)
      : await runPhotoModelBuild(request, { timeoutMs: 120_000, ...(heapMb === undefined ? {} : { maxHeapMb: heapMb }) });
    const wallMs = performance.now() - started;
    const used = process.cpuUsage(cpu);
    peak = Math.max(peak, process.memoryUsage.rss());
    return {
      output,
      run: { wallMs: Math.round(wallMs), buildMs: output.report.ms.build, cpuMs: Math.round((used.user + used.system) / 1000), rssBeforeMb: mb(rssBefore), rssPeakMb: inline ? null : mb(peak) },
    };
  } finally {
    if (sampler) clearInterval(sampler);
  }
}

async function main(): Promise<unknown> {
  const options = flags(process.argv.slice(2));
  const runs = integer(options.get('runs'), 'runs', 1, 50) ?? 5;
  const heapMb = integer(options.get('heap'), 'heap', 16, 4096);
  const inline = options.has('inline');
  // libvips keeps recent operations and their pixels for the whole process (sharp's default: up to 50 MB).
  if (options.has('no-cache')) sharp.cache(false);
  const input = await sample(options);
  const pixels = await Promise.all(input.photos.map(async (photo) => { const meta = await sharp(photo).metadata(); return meta.width * meta.height; }));
  const decodedMb = pixels.map((count) => (count * 3) / MB);
  const buildOptions = optionsFor(Math.max(...pixels));
  const results: Run[] = [];
  let last: PhotoModelDraftOutput | null = null;
  for (let i = 0; i < runs; i++) {
    const { run, output } = await once(input, buildOptions, inline, heapMb);
    results.push(run);
    last = output;
    process.stderr.write(`run ${i + 1}: wall ${run.wallMs} ms, build ${run.buildMs} ms, cpu ${run.cpuMs} ms, rss before ${run.rssBeforeMb} MB${run.rssPeakMb === null ? '' : `, peak ${run.rssPeakMb} MB (+${mb((run.rssPeakMb - run.rssBeforeMb) * MB)} MB)`}\n`);
  }
  const of = (pick: (run: Run) => number) => {
    const sorted = results.map(pick).sort((a, b) => a - b);
    return { min: sorted[0]!, median: sorted[Math.floor(sorted.length / 2)]!, max: sorted[sorted.length - 1]! };
  };
  const report = last!.report;
  return {
    mode: inline ? 'inline' : 'thread',
    sharpCache: !options.has('no-cache'),
    machine: { cpus: cpus().length, cpu: cpus()[0]?.model ?? 'unknown', memoryMb: Math.round(totalmem() / MB), node: process.version, platform: `${process.platform}-${process.arch}`, sharpThreads: sharp.concurrency() },
    input: {
      photos: input.photos.length,
      from: input.from,
      photoFileMb: mb(input.photos.reduce((sum, photo) => sum + photo.length, 0)),
      largestDecodedMb: Math.round(Math.max(...decodedMb) * 10) / 10,
      draft: options.get('draft') ?? 'built-in sample',
      maxPhotoPixels: buildOptions.maxPhotoPixels ?? STORED_PHOTO_PIXELS,
      size: input.size,
    },
    build: { ok: report.ok, triangles: report.triangles, glbBytes: report.bytes, photosDecoded: report.photosDecoded, frontPhoto: report.frontPhoto, swatches: report.swatches.map((s) => s.outcome), notes: report.notes.length },
    runs,
    wallMs: of((run) => run.wallMs),
    buildMs: of((run) => run.buildMs),
    cpuMs: of((run) => run.cpuMs),
    rssBeforeMb: of((run) => run.rssBeforeMb),
    ...(inline ? {} : { rssPeakMb: of((run) => run.rssPeakMb!), rssRiseMb: of((run) => mb((run.rssPeakMb! - run.rssBeforeMb) * MB)) }),
    /** The process's high-water mark over all runs, as the kernel counts it. */
    maxRssMb: mb(process.resourceUsage().maxRSS * 1024),
  };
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
