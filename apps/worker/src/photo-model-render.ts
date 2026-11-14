/**
 * OC-10a part 3b (review M6) — the six overall views of a photo model, rendered through the worker's own Blender path
 * (`convert.ts` `blenderWorkspace`): the locked-down runner in production, a sibling container or a local binary
 * elsewhere, nothing when Blender is off. The CLI keeps its own local runner (`photo-model/render.ts`); both run the
 * same `photo-model/render.py`.
 *
 * It lives outside `photo-model/` because that folder is tooling without environment and `convert.ts` reads the
 * worker's configuration. Nothing is read from or written to storage or the database here: the render job (part 3c)
 * hands in the normalised GLB and the product's declared size, and stores what comes back.
 *
 * What a render job is allowed, and why (the numbers that are still to be measured on the server are marked):
 *  - outputs: the six names of `VIEW_NAMES` as PNG. `front.png` and `left.png` were in the closed list already; the
 *    other four were added to it on both sides (`runner-link.ts` `RUNNER_OUTPUTS`, `blender-runner.py` `OUTPUTS`), so
 *    the runner image and the worker must be deployed together. No close-up: those are out of this slice.
 *  - PNG size: every output must be exactly 768 x 768 (`BLENDER_PNG_SIZES`); any other size fails the job.
 *  - PNG bytes: at most 1.5 MiB each (`RUNNER_PNG_BYTES`, both sides).
 *  - time: Blender is ended after `timeoutSeconds`. TO BE MEASURED on the server: six views of the owner's chair at
 *    768 px and 48 samples took 25 to 28 s on twelve Apple M4 Pro cores and 146 s when held to two threads, as the
 *    runner holds it (224 s of CPU either way); the runner's two cores are not faster. The old fixed 180 s would not
 *    do. 480 s is the starting value, chosen to be enough rather than tight; the runner allows at most 600.
 *  - arguments: six (mode, size, samples, width, depth, height) of the runner's eight.
 */
import { readFile } from 'node:fs/promises';
import { VIEW_NAMES, type ViewName } from '@keyif/photo-model';
import type { BlueprintSize } from '@keyif/scene-engine/blueprint';
import { BlenderInfrastructureError } from './blender-runner/runner-link.js';
import { blenderWorkspace, ConversionError, type BlenderJobLimits, type BlenderOutput } from './convert.js';

export const PHOTO_MODEL_RENDER = {
  /** Side of each view in pixels (OC-10a D8). */
  sizePx: 768,
  /** Cycles samples per pixel, denoised: what the spike rendered with. */
  samples: 48,
  /** Blender's time limit for the six views, in seconds. A starting value until the server is measured (see above). */
  timeoutSeconds: 480,
} as const satisfies { sizePx: NonNullable<BlenderJobLimits['pngSize']>; samples: number; timeoutSeconds: number };

/** The outputs of a render job, in the order of `VIEW_NAMES`; the first is the one Blender is given as its destination. */
export const PHOTO_MODEL_RENDER_OUTPUTS: BlenderOutput[] = VIEW_NAMES.map((view) => `${view}.png` as const);

const finitePositive = (value: number) => Number.isFinite(value) && value > 0;

/**
 * Renders the six views of `glb` (the normalised model) framed on the declared size, in metres. Throws what
 * `blenderWorkspace` throws: `ConversionError` `BLENDER_UNAVAILABLE` when Blender is off, `BlenderInfrastructureError`
 * for plumbing, a plain error for Blender's own verdict (a failed script, the time limit, an output that is missing,
 * too large or not 768 x 768). `photoModelRenderFailure` turns those into the job's failure code.
 */
export async function renderPhotoModelViews(glb: Buffer, size: BlueprintSize, signal?: AbortSignal): Promise<Record<ViewName, Buffer>> {
  if (![size.width, size.depth, size.height].every(finitePositive)) throw new Error('A photo-model render needs a positive declared size');
  const python = await readFile(new URL('./photo-model/render.py', import.meta.url), 'utf8');
  // Numbers only: nothing a vendor or a model wrote reaches Blender's command line.
  const args = ['views', String(PHOTO_MODEL_RENDER.sizePx), String(PHOTO_MODEL_RENDER.samples), String(size.width), String(size.depth), String(size.height)];
  const outputs = await blenderWorkspace(glb, 'glb', python, PHOTO_MODEL_RENDER_OUTPUTS, args, signal, {
    pngSize: PHOTO_MODEL_RENDER.sizePx,
    timeoutSeconds: PHOTO_MODEL_RENDER.timeoutSeconds,
  });
  return Object.fromEntries(VIEW_NAMES.map((view) => [view, outputs[`${view}.png`]!])) as Record<ViewName, Buffer>;
}

/**
 * The failure code a render job writes (OC-10a D1) for an error of `renderPhotoModelViews`: `BLENDER_UNAVAILABLE`
 * when there was no Blender to ask (off, no runner, a lost connection: the model is not at fault and the job may be
 * tried again), `RENDER_FAILED` for everything Blender itself said. An abort is neither: it is thrown on.
 */
export function photoModelRenderFailure(error: unknown): 'BLENDER_UNAVAILABLE' | 'RENDER_FAILED' {
  if (error instanceof Error && error.name === 'AbortError') throw error;
  if (error instanceof BlenderInfrastructureError) return 'BLENDER_UNAVAILABLE';
  if (error instanceof ConversionError && error.code === 'BLENDER_UNAVAILABLE') return 'BLENDER_UNAVAILABLE';
  return 'RENDER_FAILED';
}
