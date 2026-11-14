/**
 * OC-01 — one build of the photo route: a model's draft + the product's declared size and prepared photos → GLB,
 * validation facts, renders and a contact sheet. Pure orchestration; nothing here talks to a database, a queue or a
 * model.
 */
import { DEFAULT_ASSET_BUDGET } from '@keyif/jobs';
import {
  MATERIAL_LOOKS,
  blueprintFromDraft,
  buildBlueprint,
  type Blueprint,
  type BlueprintIssue,
  type BlueprintSize,
} from '@keyif/scene-engine/blueprint';
import { inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from '../glb.js';
import { closeupFrame, normaliseShift, type Closeup, type CloseupFrame } from './closeups.js';
import { blueprintGlb } from './glb.js';
import { rectifyQuad, sampleColour, type Quad } from './rectify.js';
import { renderViewsAndCloseups, VIEW_NAMES, type ViewName } from './render.js';
import { swatchTile } from './swatch.js';
import { contactSheet } from './sheet.js';

/** A sampled patch with more spread than this (0-255) is an edge, a highlight or a pattern, not a flat colour. */
const FLAT_PATCH = 14;
const FRONT_TEXTURE_PX = 1024;

export interface ColourChoice {
  material: string;
  /** The model's own estimate. */
  stated: string;
  /** What the photo shows at the sample point, when a sample was given. */
  sampled: string | null;
  spread: number | null;
  used: 'stated' | 'sampled';
}

export interface PhotoModelBuild {
  ok: boolean;
  /** Adjustments made while reading the draft, or why it could not be read. */
  notes: string[];
  issues: BlueprintIssue[];
  colours: ColourChoice[];
  /** `unused`: the draft gave a front photo, but no part that can show one asked for it. */
  frontPhoto: 'none' | 'off' | 'used' | 'unused' | 'rejected';
  /** Materials that asked for a pattern from a photo, and what became of each. */
  swatches: { material: string; outcome: 'used' | 'off' | 'reflective' | 'no-photo' | 'too-small'; repeat: number | null; photoColour: string | null }[];
  triangles: number;
  bytes: number;
  bounds: { min: number[]; max: number[] } | null;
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
 * Materials that are only ever a tube: rings and the cords of panels (a rope, a cane). Their pattern runs along the tube
 * (a braid, a wrap), which a mirrored tile would turn into diamonds, so they take a wrapped tile. A material that is also
 * a box, a bar, a front, a handle or a solid panel keeps the mirrored tile it always had.
 */
export function tubeMaterials(blueprint: Blueprint): Set<string> {
  const tubes = new Set<string>();
  const other = new Set<string>();
  for (const ring of blueprint.rings) tubes.add(ring.material);
  for (const panel of blueprint.panels) (panel.fill.kind === 'solid' ? other : tubes).add(panel.material);
  for (const box of blueprint.boxes) other.add(box.material);
  for (const cylinder of blueprint.cylinders) other.add(cylinder.material);
  for (const fronts of blueprint.fronts) {
    other.add(fronts.material);
    other.add(fronts.handle.material);
    if (fronts.frame) other.add(fronts.frame.material);
    for (const cell of fronts.cells) if (cell.material) other.add(cell.material);
    for (const recess of fronts.recesses) if (recess.material) other.add(recess.material);
  }
  for (const id of other) tubes.delete(id);
  return tubes;
}

export async function buildPhotoModel(
  draft: unknown,
  size: BlueprintSize,
  photos: readonly Buffer[],
  options: PhotoModelOptions,
): Promise<PhotoModelOutput> {
  const started = Date.now();
  const empty = { blueprint: null, glb: null, renders: {}, closeups: {}, sheet: null, renderSheet: null };
  const report: PhotoModelBuild = {
    ok: false,
    notes: [],
    issues: [],
    colours: [],
    frontPhoto: 'none',
    swatches: [],
    triangles: 0,
    bytes: 0,
    bounds: null,
    validation: [],
    closeups: [],
    ms: { build: 0, render: 0 },
  };
  const read = blueprintFromDraft(draft, size);
  report.notes = read.notes;
  if (!read.blueprint) return { ...empty, report };
  const blueprint = read.blueprint;
  if (blueprint.frontPhoto && !options.frontPhoto) {
    blueprint.frontPhoto = null;
    report.frontPhoto = 'off';
  }

  for (const material of blueprint.materials) {
    const choice: ColourChoice = { material: material.id, stated: material.color, sampled: null, spread: null, used: 'stated' };
    const photo = material.sample ? photos[material.sample.photo] : undefined;
    if (material.sample && photo) {
      const sample = await sampleColour(photo, material.sample.x, material.sample.y);
      choice.sampled = sample.hex;
      choice.spread = Math.round(sample.spread * 10) / 10;
      // Glass and mirror have no colour of their own in a photo; a busy patch is not a material colour either.
      const look = MATERIAL_LOOKS[material.preset];
      if (options.colour === 'sampled' && sample.spread <= FLAT_PATCH && !look.glass && material.preset !== 'mirror') {
        material.color = sample.hex;
        choice.used = 'sampled';
      }
    }
    report.colours.push(choice);
  }

  // The front photo is straightened before anything is built: if it cannot be, the blueprint is built without
  // one, so no face is left waiting for an image that does not exist.
  let texture: Buffer | undefined;
  if (blueprint.frontPhoto) {
    const photo = photos[blueprint.frontPhoto.photo];
    const aspect = size.width / size.height;
    const width = aspect >= 1 ? FRONT_TEXTURE_PX : Math.max(16, Math.round(FRONT_TEXTURE_PX * aspect));
    const height = aspect >= 1 ? Math.max(16, Math.round(FRONT_TEXTURE_PX / aspect)) : FRONT_TEXTURE_PX;
    const corners: Quad = blueprint.frontPhoto.corners;
    const rectified = photo ? await rectifyQuad(photo, corners, width, height) : null;
    if (rectified) texture = rectified;
    else {
      blueprint.frontPhoto = null;
      report.frontPhoto = 'rejected';
    }
  }

  const build = buildBlueprint(blueprint, size);
  report.issues = build.issues;
  report.triangles = build.triangles;
  if (build.groups.length === 0) return { ...empty, blueprint, report };
  report.bounds = build.bounds;
  if (texture) {
    if (build.groups.some((group) => group.photo)) report.frontPhoto = 'used';
    else {
      texture = undefined;
      blueprint.frontPhoto = null;
      report.frontPhoto = 'unused';
    }
  }

  const swatches = new Map<string, { jpeg: Buffer; repeat: number }>();
  const tubes = tubeMaterials(blueprint);
  for (const material of blueprint.materials) {
    if (!material.swatch) continue;
    const entry: PhotoModelBuild['swatches'][number] = { material: material.id, outcome: 'off', repeat: null, photoColour: null };
    report.swatches.push(entry);
    if (!options.swatch) continue;
    const photo = photos[material.swatch.photo];
    if (MATERIAL_LOOKS[material.preset].reflective) entry.outcome = 'reflective';
    else if (!photo) entry.outcome = 'no-photo';
    else {
      const [left, top, right, bottom] = material.swatch.rect;
      const tile = await swatchTile(photo, [left, top, right, bottom], material.swatch.width, material.swatch.quarterTurn, material.color, tubes.has(material.id) ? 'wrap' : 'mirror');
      entry.outcome = tile ? 'used' : 'too-small';
      if (tile) {
        swatches.set(material.id, { jpeg: tile.jpeg, repeat: tile.repeat });
        entry.repeat = Math.round(tile.repeat * 1000) / 1000;
        entry.photoColour = tile.photoColour;
      }
    }
  }

  // Normalise as the pipeline does, and judge, save and render that: what is seen is what would be stored.
  const normalised = await normalizeGlb(await readGlb(await blueprintGlb(blueprint, build, { ...(texture ? { front: texture } : {}), swatches })));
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
  const shift = normaliseShift(build.bounds);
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
