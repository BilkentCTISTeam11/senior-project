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
 *  - PNG bytes: at most 1.5 MiB each (`RUNNER_PNG_BYTES`), on both sides and only in a job that asks for one of the
 *    four views above; a 256 px job keeps its 1 MiB.
 *  - time: Blender is ended after `timeoutSeconds`. TO BE MEASURED on the server: six views of the owner's chair at
 *    768 px and 48 samples took 25 to 28 s on twelve Apple M4 Pro cores and 146 s when held to two threads, as the
 *    runner holds it (224 s of CPU either way); the runner's two cores are not faster. The old fixed 180 s would not
 *    do. 480 s is the starting value, chosen to be enough rather than tight; the runner allows at most 600.
 *  - arguments: six (mode, size, samples, width, depth, height) of the runner's eight; OC-22: seven for a DETAILED version
 *    (its look's fixed token); OC-27: eight when PHOTO_MODEL_DETAILED_TOP_LIGHT adds the top light's fixed token.
 */
import { readFile } from 'node:fs/promises';
import { VIEW_NAMES, type ViewName } from '@keyif/photo-model';
import type { BlueprintSize } from '@keyif/scene-engine/blueprint';
import { BlenderInfrastructureError } from './blender-runner/runner-link.js';
import { config } from './config.js';
import { blenderWorkspace, ConversionError, plumbingFailure, type BlenderJobLimits, type BlenderOutput } from './convert.js';

export const PHOTO_MODEL_RENDER = {
  /** Side of each view in pixels (OC-10a D8). */
  sizePx: 768,
  /** Cycles samples per pixel, denoised: what the spike rendered with. */
  samples: 48,
  /** Blender's time limit for the six views, in seconds. A starting value until the server is measured (see above). */
  timeoutSeconds: 480,
} as const satisfies { sizePx: NonNullable<BlenderJobLimits['pngSize']>; samples: number; timeoutSeconds: number };

/**
 * OC-22: the engine that made the version. A DETAILED version is lit as the owner's reference render was (`render.py`'s
 * `look=detailed`: a dim even world, three area lights, no bright room for a gloss coat to mirror), so the grain of a photo
 * swatch stays visible under the clearcoat; a FAST version (and any other value) renders exactly as before.
 */
export type PhotoModelRenderEngine = 'FAST' | 'DETAILED';
export const PHOTO_MODEL_DETAILED_LOOK = 'look=detailed';
/** OC-27 §5.0b: the fixed token of the DETAILED look's top light (`render.py`'s `light=top`), sent only with the look. */
export const PHOTO_MODEL_DETAILED_TOP_LIGHT = 'light=top';
/**
 * OC-30 step 3: the candidate light balances of the DETAILED look (`render.py` `DETAILED_BALANCES`), for the owner's choice on
 * a sample sheet. The offline harness asks for one; the render job only what `PHOTO_MODEL_F4_LIGHT` says.
 */
export const PHOTO_MODEL_LIGHT_CANDIDATES = ['today', 'mild', 'strong', 'balanced'] as const;
export type PhotoModelLightCandidate = `${(typeof PHOTO_MODEL_LIGHT_CANDIDATES)[number]}${'' | '+room'}`;
/**
 * The light of a DETAILED version finished with `f4`: THE OWNER'S CHOICE IS THIS ONE LINE (for example `'balanced'`). Null: today's look, with
 * the arguments of every other version. No other finish reads it.
 */
// Owner, 2026-12-22: liked `mild` and `balanced`; `balanced` keeps the material's colour best (OC-30 step 3).
export const PHOTO_MODEL_F4_LIGHT: PhotoModelLightCandidate | null = 'balanced';
/** The light a version is rendered with: its engine and `build_report.finish.version`, both as stored. Anything but DETAILED with `f4`: none. */
export const photoModelLightOf = (engine: unknown, finish: unknown, f4Light: PhotoModelLightCandidate | null = PHOTO_MODEL_F4_LIGHT): PhotoModelLightCandidate | undefined =>
  (engine === 'DETAILED' && finish === 'f4' ? f4Light ?? undefined : undefined);

/** The outputs of a render job, in the order of `VIEW_NAMES`; the first is the one Blender is given as its destination. */
export const PHOTO_MODEL_RENDER_OUTPUTS: BlenderOutput[] = VIEW_NAMES.map((view) => `${view}.png` as const);

const finitePositive = (value: number) => Number.isFinite(value) && value > 0;

/**
 * Renders the six views of `glb` (the normalised model) framed on the declared size, in metres. Throws what
 * `blenderWorkspace` throws: `ConversionError` `BLENDER_UNAVAILABLE` when Blender is off, `BlenderInfrastructureError`
 * for plumbing, a plain error for Blender's own verdict (a failed script, the time limit, an output that is missing,
 * too large or not 768 x 768). `photoModelRenderFailure` turns those into the job's failure code.
 * `light` (OC-30 step 3: the harness, or `photoModelLightOf`) asks for a candidate balance of a DETAILED version in place of the top light.
 */
export async function renderPhotoModelViews(glb: Buffer, size: BlueprintSize, signal?: AbortSignal, engine: PhotoModelRenderEngine = 'FAST', light?: PhotoModelLightCandidate): Promise<Record<ViewName, Buffer>> {
  if (![size.width, size.depth, size.height].every(finitePositive)) throw new Error('A photo-model render needs a positive declared size');
  const python = await readFile(new URL('./photo-model/render.py', import.meta.url), 'utf8');
  // Numbers only: nothing a vendor or a model wrote reaches Blender's command line. OC-22: a DETAILED version adds the
  // fixed token of its look (seven of the runner's eight arguments); a FAST one sends exactly the six it always did.
  // OC-27: with PHOTO_MODEL_DETAILED_TOP_LIGHT on, a DETAILED version also sends the top light's fixed token (eight).
  if (light !== undefined && engine !== 'DETAILED') throw new Error('A light candidate is for a DETAILED render only');
  const lightToken = light !== undefined ? [`light=${light}`] : config.PHOTO_MODEL_DETAILED_TOP_LIGHT === 'on' ? [PHOTO_MODEL_DETAILED_TOP_LIGHT] : [];
  const detailed = engine === 'DETAILED' ? [PHOTO_MODEL_DETAILED_LOOK, ...lightToken] : [];
  const args = ['views', String(PHOTO_MODEL_RENDER.sizePx), String(PHOTO_MODEL_RENDER.samples), String(size.width), String(size.depth), String(size.height),
    ...detailed];
  const outputs = await blenderWorkspace(glb, 'glb', python, PHOTO_MODEL_RENDER_OUTPUTS, args, signal, {
    pngSize: PHOTO_MODEL_RENDER.sizePx,
    timeoutSeconds: PHOTO_MODEL_RENDER.timeoutSeconds,
  });
  return Object.fromEntries(VIEW_NAMES.map((view) => [view, outputs[`${view}.png`]!])) as Record<ViewName, Buffer>;
}

/**
 * The failure code a render job writes (OC-10a D1) for an error of `renderPhotoModelViews`. `signal` is the one the
 * render was given.
 *  - The job's own stop is not a failure of anything: when `signal` is aborted the error is thrown on, whatever it
 *    is (an aborted signal throws its reason, which may be a `TimeoutError` or any error), and so is an `AbortError`.
 *  - `BLENDER_UNAVAILABLE`: there was no Blender to ask, or it could not do the work for a reason that is not the
 *    model's: off, no runner, a lost connection, a binary that cannot be started, the time limit, a full disk.
 *  - `RENDER_FAILED`: what Blender itself said of the model: a failed script, a crash, an output that is missing, too
 *    large, not a PNG or not 768 x 768.
 * This is the classification only. What the render job (`photo-model-jobs.ts`, part 3c) does with
 * `BLENDER_UNAVAILABLE`: Blender's time limit is never written (the job gives its try back, and a model that always
 * runs out of time ends as the run's `WORKER_TIMEOUT`); "switched off" is written at once; every other cause is
 * written only on the last try and gives the try back before it.
 */
export function photoModelRenderFailure(error: unknown, signal?: AbortSignal): 'BLENDER_UNAVAILABLE' | 'RENDER_FAILED' {
  if (signal?.aborted) throw error;
  const plumbing = error instanceof ConversionError && error.plumbing ? error.plumbing : plumbingFailure(error);
  if (plumbing === 'ABORTED') throw error;
  if (error instanceof BlenderInfrastructureError) return 'BLENDER_UNAVAILABLE';
  if (error instanceof ConversionError && error.code === 'BLENDER_UNAVAILABLE') return 'BLENDER_UNAVAILABLE';
  return plumbing ? 'BLENDER_UNAVAILABLE' : 'RENDER_FAILED';
}
