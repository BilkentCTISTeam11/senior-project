/**
 * OC-01 — one build of the photo route as the CLI and the spike use it: a model's draft + the product's declared size
 * and prepared photos → GLB, validation facts, renders and a contact sheet. Pure orchestration; nothing here talks
 * to a database, a queue or a model.
 *
 * OC-10a part 1b: the part that needs the photo files (reading the draft, colours, the front photo, swatches, the
 * GLB) is `buildPhotoModelGlb` in `@keyif/photo-model`, which the API will run in a thread. This wrapper keeps the
 * signature and the output the CLI had, byte for byte: it normalises that GLB as the pipeline does, validates it and
 * renders it. In production those three are the render job's.
 */
import { DEFAULT_ASSET_BUDGET } from '@keyif/jobs';
import {
  buildPhotoModelGlb,
  closeupFrame,
  contactSheet,
  normaliseShift,
  type Closeup,
  type CloseupFrame,
  type PhotoModelDraftBuild,
} from '@keyif/photo-model';
import type { Blueprint, BlueprintSize } from '@keyif/scene-engine/blueprint';
import { inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from '../glb.js';
import { renderViewsAndCloseups, VIEW_NAMES, type ViewName } from './render.js';

export type { ColourChoice } from '@keyif/photo-model';

export interface PhotoModelBuild extends Omit<PhotoModelDraftBuild, 'photosDecoded' | 'ms'> {
  /** Size of the normalised GLB. */
  bytes: number;
  /** What the production pipeline would say about the normalised model at the declared size. */
  validation: { code: string; message: string }[];
  /** The close-ups that were rendered, and what each shows in the draft's millimetres. */
  closeups: { id: string; widthPx: number; heightPx: number; shown: CloseupFrame['shown'] }[];
  ms: { build: number; render: number };
}

export interface PhotoModelOutput {
  report: PhotoModelBuild;
  blueprint: Blueprint | null;
  /** The normalised model, as the production pipeline would store it. */
  glb: Buffer | null;
  renders: Partial<Record<ViewName, Buffer>>;
  /** One PNG per close-up that was asked for, by its id. */
  closeups: Record<string, Buffer>;
  /** Reference photos above, renders below. */
  sheet: Buffer | null;
  /** Renders only (no vendor photo in it). */
  renderSheet: Buffer | null;
}

export interface PhotoModelOptions {
  /** `stated` keeps the model's colours; `sampled` replaces one with a flat patch measured in a photo. */
  colour: 'stated' | 'sampled';
  /** Whether a front photo in the draft is rectified and put on the fronts. */
  frontPhoto: boolean;
  /** Whether a material's swatch region is made into a tiling texture. */
  swatch: boolean;
  render: { tmpRoot: string; sizePx: number; samples: number; signal?: AbortSignal; closeups?: readonly Closeup[] } | null;
}

/**
 * The CLI's photos are what `prepare` wrote: up to 2576 px on the long side (`cli.ts` `--max-edge`), more than a
 * stored photo's 2048, which is the package's default limit. A CLI on a developer's machine may also keep all twelve
 * decoded at once; the API's build keeps the package's defaults.
 */
export const PREPARED_PHOTO_PIXELS = 2576 * 2576;

export async function buildPhotoModel(
  draft: unknown,
  size: BlueprintSize,
  photos: readonly Buffer[],
  options: PhotoModelOptions,
): Promise<PhotoModelOutput> {
  const started = Date.now();
  const built = await buildPhotoModelGlb(draft, size, photos, {
    colour: options.colour,
    frontPhoto: options.frontPhoto,
    swatch: options.swatch,
    maxPhotoPixels: PREPARED_PHOTO_PIXELS,
    maxHeldPixels: 12 * PREPARED_PHOTO_PIXELS,
  });
  // The report as it has always been written to `build.json`, key for key.
  const report: PhotoModelBuild = {
    ok: false,
    notes: built.report.notes,
    issues: built.report.issues,
    colours: built.report.colours,
    frontPhoto: built.report.frontPhoto,
    swatches: built.report.swatches,
    triangles: built.report.triangles,
    bytes: 0,
    bounds: built.report.bounds,
    validation: [],
    closeups: [],
    ms: { build: 0, render: 0 },
  };
  const { blueprint } = built;
  if (!built.glb || !blueprint || !report.bounds) return { report, blueprint, glb: null, renders: {}, closeups: {}, sheet: null, renderSheet: null };

  // Normalise as the pipeline does, and judge, save and render that: what is seen is what would be stored.
  const normalised = await normalizeGlb(await readGlb(Buffer.from(built.glb.buffer, built.glb.byteOffset, built.glb.byteLength)));
  const glb = await writeGlb(normalised);
  report.bytes = glb.length;
  const facts = await inspectGlb(normalised);
  report.validation = validateGlb(facts, glb.length, DEFAULT_ASSET_BUDGET, size).map((issue) => ({ code: issue.code, message: issue.message }));
  if (!facts.hasDefaultScene) report.validation.push({ code: 'NO_DEFAULT_SCENE', message: 'The file has no default scene.' });
  if (facts.primitivesWithoutNormals > 0) report.validation.push({ code: 'MISSING_NORMALS', message: 'A primitive has no normals.' });
  report.ok = true;
  report.ms.build = Date.now() - started;
  if (!options.render) return { report, blueprint, glb, renders: {}, closeups: {}, sheet: null, renderSheet: null };

  const renderStarted = Date.now();
  // A close-up is asked for in the draft's coordinates. The model that is rendered was moved by normalising it, so
  // each camera is moved the same way: by the centre and the floor of the bounds the builder reported.
  const wanted = options.render.closeups ?? [];
  const shift = normaliseShift(report.bounds);
  const frames = wanted.map((closeup) => closeupFrame(closeup, size, shift));
  const { views: renders, closeups: closeupPngs } = await renderViewsAndCloseups(glb, size, frames, options.render);
  report.ms.render = Date.now() - renderStarted;
  report.closeups = wanted.map((closeup, i) => ({ id: closeup.id, widthPx: frames[i]!.widthPx, heightPx: frames[i]!.heightPx, shown: frames[i]!.shown }));
  const row = VIEW_NAMES.map((view) => renders[view]);
  return {
    report,
    blueprint,
    glb,
    renders,
    closeups: Object.fromEntries(wanted.map((closeup, i) => [closeup.id, closeupPngs[i]!])),
    sheet: await contactSheet([photos.slice(0, 6), row]),
    renderSheet: await contactSheet([row]),
  };
}
