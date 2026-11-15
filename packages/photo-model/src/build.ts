/**
 * OC-01 — one build of the photo route: a model's draft + the product's declared size and its photos → a GLB and what
 * was done to make it. Pure: nothing here talks to a database, a queue, storage, a model or Blender, and nothing is
 * kept between two builds (no module-level state), so it can run in a `worker_threads` thread (`thread.ts`).
 *
 * OC-10a part 1b: this is the half of the old worker build that needs the photo files. Normalising the model,
 * validating it against the asset budget and rendering it stay with the worker (`apps/worker/src/photo-model/build.ts`
 * for the CLI, the render job in production), which is given the GLB written here and never a photo file.
 */
import {
  MATERIAL_LOOKS,
  blueprintFromDraft,
  buildBlueprint,
  type Blueprint,
  type BlueprintIssue,
  type BlueprintSize,
} from '@keyif/scene-engine/blueprint';
import { blueprintGlb } from './glb.js';
import { photoDecoder } from './photos.js';
import { rectifyDecoded, sampleDecoded, type Quad } from './rectify.js';
import { swatchTileDecoded } from './swatch.js';

/** A sampled patch with more spread than this (0-255) is an edge, a highlight or a pattern, not a flat colour. */
export const COLOUR_FLAT_PATCH = 14;
const FLAT_PATCH = COLOUR_FLAT_PATCH;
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

/** What a build did. Plain data: it crosses a thread boundary and is stored as JSON. */
export interface PhotoModelDraftBuild {
  /** True when a GLB was written. */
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
  /** Size of the GLB written here (not normalised). */
  bytes: number;
  /** The builder's bounds, in metres, before any normalising: how far the render job will move the model. */
  bounds: { min: number[]; max: number[] } | null;
  /** Photos decoded for this build: each photo that was read, once. */
  photosDecoded: number;
  ms: { build: number };
}

export interface PhotoModelDraftOutput {
  report: PhotoModelDraftBuild;
  blueprint: Blueprint | null;
  /** The model as built: the declared box's floor centre at the origin, not normalised, not validated. */
  glb: Uint8Array | null;
}

export interface PhotoModelBuildOptions {
  /** `stated` keeps the model's colours; `sampled` replaces one with a flat patch measured in a photo. */
  colour: 'stated' | 'sampled';
  /** Whether a front photo in the draft is rectified and put on the fronts. */
  frontPhoto: boolean;
  /** Whether a material's swatch region is made into a tiling texture. */
  swatch: boolean;
  /** A photo with more pixels is refused. Default `STORED_PHOTO_PIXELS` (2048 x 2048); the CLI passes more for its prepared photos. */
  maxPhotoPixels?: number;
  /** The decoded pixels kept at one time; past it a photo is decoded again at its next read. Default `HELD_PHOTO_PIXELS`. */
  maxHeldPixels?: number;
}

/**
 * Builds the GLB of a draft. `photos` are the product's photos as files (JPEG, PNG or WebP bytes), in the order the
 * draft numbers them. Each photo the draft reads is decoded once, whatever the number of materials that sample it.
 */
export async function buildPhotoModelGlb(
  draft: unknown,
  size: BlueprintSize,
  photos: readonly Uint8Array[],
  options: PhotoModelBuildOptions,
): Promise<PhotoModelDraftOutput> {
  const started = Date.now();
  const report: PhotoModelDraftBuild = {
    ok: false,
    notes: [],
    issues: [],
    colours: [],
    frontPhoto: 'none',
    swatches: [],
    triangles: 0,
    bytes: 0,
    bounds: null,
    photosDecoded: 0,
    ms: { build: 0 },
  };
  const done = (blueprint: Blueprint | null, glb: Uint8Array | null): PhotoModelDraftOutput => {
    report.ms.build = Date.now() - started;
    return { report, blueprint, glb };
  };
  const read = blueprintFromDraft(draft, size);
  report.notes = read.notes;
  if (!read.blueprint) return done(null, null);
  const blueprint = read.blueprint;
  if (blueprint.frontPhoto && !options.frontPhoto) {
    blueprint.frontPhoto = null;
    report.frontPhoto = 'off';
  }

  // Every read of a photo this build is going to make, so that each photo is decoded once and let go after its last.
  const reads: number[] = [];
  for (const material of blueprint.materials) {
    if (material.sample) reads.push(material.sample.photo);
    if (material.swatch && options.swatch && !MATERIAL_LOOKS[material.preset].reflective) reads.push(material.swatch.photo);
  }
  if (blueprint.frontPhoto) reads.push(blueprint.frontPhoto.photo);
  const decoder = photoDecoder(photos, reads, {
    ...(options.maxPhotoPixels === undefined ? {} : { maxPixels: options.maxPhotoPixels }),
    ...(options.maxHeldPixels === undefined ? {} : { maxHeldPixels: options.maxHeldPixels }),
  });

  for (const material of blueprint.materials) {
    const choice: ColourChoice = { material: material.id, stated: material.color, sampled: null, spread: null, used: 'stated' };
    const photo = material.sample ? await decoder.take(material.sample.photo) : undefined;
    if (material.sample && photo) {
      const sample = sampleDecoded(photo, material.sample.x, material.sample.y);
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
    const photo = await decoder.take(blueprint.frontPhoto.photo);
    const aspect = size.width / size.height;
    const width = aspect >= 1 ? FRONT_TEXTURE_PX : Math.max(16, Math.round(FRONT_TEXTURE_PX * aspect));
    const height = aspect >= 1 ? Math.max(16, Math.round(FRONT_TEXTURE_PX / aspect)) : FRONT_TEXTURE_PX;
    const corners: Quad = blueprint.frontPhoto.corners;
    const rectified = photo ? await rectifyDecoded(photo, corners, width, height) : null;
    if (rectified) texture = rectified;
    else {
      blueprint.frontPhoto = null;
      report.frontPhoto = 'rejected';
    }
  }

  const build = buildBlueprint(blueprint, size);
  report.issues = build.issues;
  report.triangles = build.triangles;
  if (build.groups.length === 0) {
    report.photosDecoded = decoder.decodes;
    return done(blueprint, null);
  }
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
  for (const material of blueprint.materials) {
    if (!material.swatch) continue;
    const entry: PhotoModelDraftBuild['swatches'][number] = { material: material.id, outcome: 'off', repeat: null, photoColour: null };
    report.swatches.push(entry);
    if (!options.swatch) continue;
    const photo = MATERIAL_LOOKS[material.preset].reflective ? undefined : await decoder.take(material.swatch.photo);
    if (MATERIAL_LOOKS[material.preset].reflective) entry.outcome = 'reflective';
    else if (!photo) entry.outcome = 'no-photo';
    else {
      const [left, top, right, bottom] = material.swatch.rect;
      const tile = await swatchTileDecoded(photo, [left, top, right, bottom], material.swatch.width, material.swatch.quarterTurn, material.color, 'wrap');
      // Always wrapped, never mirrored: a mirrored tile invents a symmetry the product does not have (a slanted weave
      // became an X on the owner's cushion, a braid became diamonds). The pattern keeps its own direction.
      entry.outcome = tile ? 'used' : 'too-small';
      if (tile) {
        swatches.set(material.id, { jpeg: tile.jpeg, repeat: tile.repeat });
        entry.repeat = Math.round(tile.repeat * 1000) / 1000;
        entry.photoColour = tile.photoColour;
      }
    }
  }

  const glb = blueprintGlb(blueprint, build, { ...(texture ? { front: texture } : {}), swatches });
  report.bytes = glb.length;
  report.photosDecoded = decoder.decodes;
  report.ok = true;
  return done(blueprint, glb);
}
