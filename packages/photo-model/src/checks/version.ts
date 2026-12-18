/**
 * OC-10a part 6 — every check of one built version, and its table. Given what the build made (its report, its
 * blueprint and its GLB), the declared size and the photos, plus what other steps measured (the scan, the frame's
 * connections, the file validation). No database, queue, storage, network or model call; the photos are bytes.
 *
 * The geometry is the builder's own, built again from the build's blueprint (the builder is deterministic), and the
 * tiles are read out of the GLB itself: the checks look at what was made, not at what the build says it made.
 */
import { buildBlueprint, type BlueprintSize } from '@keyif/scene-engine/blueprint';
import type { PhotoModelDraftOutput } from '../build.js';
import { decodePhoto, type DecodedPhoto } from '../photos.js';
import { checkColour, type ColourResult } from './colour.js';
import { checkDetail, checkFrameMeasured, checkSize, type DetailResult, type FrameMeasuredResult, type FrameScanInput, type SizeComparisonInput, type SizeResult } from './flags.js';
import { checkPartsIntersect, type IntersectResult } from './intersect.js';
import { checkPattern, glbSwatchTiles, swatchPatchGrey, tileGrey } from './pattern.js';
import { checkPartFloats, type FloatsResult } from './support.js';
import { assembleCheckTable, type CalibratedCode, type CheckTable, type ConnectionEndInput, type PatternCheckInput } from './table.js';

export interface VersionCheckInput {
  /** What `buildPhotoModelGlb` returned for this version. */
  output: PhotoModelDraftOutput;
  size: BlueprintSize;
  /** The photos the build was given, in the same order. */
  photos: readonly Uint8Array[];
  /** As given to the build (`PhotoModelBuildOptions.maxPhotoPixels`). */
  maxPhotoPixels?: number;
  /** The scan's measure (`measureScan`): its size comparison and whether its landmarks may be used. Null: no scan, or one that could not be read. */
  scan: ({ size: SizeComparisonInput } & FrameScanInput) | null;
  /** Whether the draft has frame parts (the API's `frameStyle(draft).material !== null`). */
  framePresent: boolean;
  /** The API's `checkConnections(...).ends`; null when it did not run. */
  connections: { ends: readonly ConnectionEndInput[] } | null;
  /** The file validation's issues; null when the file is not validated yet. */
  validation: readonly { code: string }[] | null;
  missingSlots?: readonly string[];
  calibrated?: Partial<Record<CalibratedCode, boolean>>;
}

export interface VersionChecks {
  table: CheckTable;
  /** The results the table was made from. */
  results: {
    size: SizeResult;
    intersect: IntersectResult | null;
    floats: FloatsResult | null;
    frame: FrameMeasuredResult;
    detail: DetailResult | null;
    colours: ColourResult[];
    patterns: PatternCheckInput[];
  };
}

/** Runs every check of this package on one built version and assembles its table. */
export async function checkPhotoModelVersion(input: VersionCheckInput): Promise<VersionChecks> {
  const { report, blueprint, glb } = input.output;
  const size = checkSize(input.scan?.size);
  const frame = checkFrameMeasured({ framePresent: input.framePresent, scan: input.scan });

  let intersect: IntersectResult | null = null;
  let floats: FloatsResult | null = null;
  let detail: DetailResult | null = null;
  if (blueprint && report.ok) {
    const { instances } = buildBlueprint(blueprint, input.size);
    intersect = checkPartsIntersect(instances, blueprint);
    floats = checkPartFloats(instances, blueprint);
    detail = checkDetail(instances, blueprint);
  }

  const colours: ColourResult[] = [];
  const patterns: PatternCheckInput[] = [];
  if (blueprint) {
    for (const choice of report.colours) {
      const material = blueprint.materials.find((m) => m.id === choice.material);
      if (!material) continue;
      colours.push(checkColour(choice, material.preset, report.swatches.find((s) => s.material === choice.material)?.photoColour ?? null));
    }
    const tiles = glb ? glbSwatchTiles(glb) : new Map<number, Uint8Array>();
    const decoded = new Map<number, DecodedPhoto | null>();
    const photoAt = async (index: number): Promise<DecodedPhoto | null> => {
      if (!decoded.has(index)) {
        const bytes = input.photos[index];
        decoded.set(index, bytes ? await decodePhoto(bytes, input.maxPhotoPixels === undefined ? {} : { maxPixels: input.maxPhotoPixels }).catch(() => null) : null);
      }
      return decoded.get(index)!;
    };
    for (const swatch of report.swatches) {
      if (swatch.outcome !== 'used' || swatch.repeat === null) continue;
      const index = blueprint.materials.findIndex((m) => m.id === swatch.material);
      const stated = blueprint.materials[index]?.swatch;
      const tile = tiles.get(index);
      if (!stated || !tile) {
        patterns.push({ material: swatch.material, direction: null, scale: null, seam: null, reason: 'NOT_APPLIED' });
        continue;
      }
      const photo = await photoAt(stated.photo);
      const cut = photo ? await swatchPatchGrey(photo, stated.rect, stated.width) : null;
      if (!cut) {
        patterns.push({ material: swatch.material, direction: null, scale: null, seam: null, reason: 'NO_PATCH' });
        continue;
      }
      const made = checkPattern({ patch: cut.patch, tile: await tileGrey(tile), quarterTurn: stated.quarterTurn, squareWidth: cut.squareWidth, repeat: swatch.repeat });
      patterns.push({ material: swatch.material, ...made, reason: null });
    }
  }

  const table = assembleCheckTable({
    size,
    builderIssues: report.issues,
    intersect,
    floats,
    connections: input.connections,
    frame,
    detail,
    colours,
    swatches: report.swatches,
    patterns,
    validation: input.validation,
    ...(input.missingSlots ? { missingSlots: input.missingSlots } : {}),
    ...(input.calibrated ? { calibrated: input.calibrated } : {}),
  });
  return { table, results: { size, intersect, floats, frame, detail, colours, patterns } };
}
