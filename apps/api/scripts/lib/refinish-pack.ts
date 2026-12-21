/**
 * OC-27 step 0.3: the offline re-finish of a stored DETAILED run (no AI call, no database, no storage).
 *
 * It re-runs FINISH on the chosen build's GLB exactly as `AgentLoop.finishGlb` feeds it (`agent-loop.ts`): the build's own
 * `out.glb` (not the version's `final/build.glb`, whose colour factors are already white), the version's `draft.swatches`
 * in their order with the bytes of the photos they name, `minEdge` by each photo's size (`swatchMinimums`, sc-3),
 * `maxBytes` = `PHOTO_MODEL_GLB_MAX_BYTES`, and (OC-27 step 1, sc-3) the vendor's pins and the released metals as FINISH
 * made them: `colourPins` of the version's recorded demands (`build_report.colours`) on the build's own report, and the
 * materials of the released metal parts (`build_report.colourReleased`). `finishAgentGlb` is called directly: the API's
 * `runAgentFinish` only moves the same pure call into a thread.
 * OC-27 §4.2a (`f2` only, as FINISH passes them): the colour regions (the version's `draft.colourRegions`, or those given to
 * the harness in their place, `--colour-region`), each with its photo's bytes, its index and whether it is a close-up, and the
 * materials whose colour the version's own revision released or changed (`revised`).
 *
 * The pack is a run's evidence folder (private: the photos are the vendor's). It is read from a path given at run time and
 * never copied into git. Layout (`runs-<id>.tgz` from the evidence bundle, extracted):
 *   summary.json                     versions[0].draft.swatches, .validation.{declared,sha256}, .build_report.{build,wait,tries,finish}
 *   photos/NN.jpg                    the stored set photos, 0-based (`draft.swatches[].photo`)
 *   builds/b<build>/w<wait>-<tries>/out.glb   the chosen build's GLB
 *   builds/b<build>/w<wait>-<tries>/report.json   its sculpt report (needed only when the version recorded colour demands)
 *   final/build.glb                  the version's build.glb as the API wrote it (expected output of this step)
 *
 * The worker's half (read, normalise, write, render) is `apps/worker/scripts/oc27-refinish-glb.ts`.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { PHOTO_MODEL_GLB_MAX_BYTES } from '@keyif/jobs/photo-model';
import sharp from 'sharp';
import type { PhotoModelSculptReport } from '@keyif/jobs/photo-model';
import { colourDemandOf, colourPins, colourReleaseOf, partMaterials, type ColourDemand, type ColourRelease } from '../../src/photo-model/agent-colour';
import { finishAgentGlb, type AgentFinishInput, type AgentFinishReport } from '../../src/photo-model/agent-finish';
import { finishColourRegionsOf } from '../../src/photo-model/agent-checks';
import { swatchMinimums } from '../../src/photo-model/agent-gates';
import { PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC3, promptVersionAtLeast } from '../../src/photo-model/runner-rules';
import { finishFromF2, type FinishVersion } from '../../src/photo-model/swatch-tile';

/** The env var the harness and its pack-backed tests read the pack's path from. */
export const REFINISH_PACK_ENV = 'OC27_REFINISH_PACK';

export interface PackSwatch { material: string; photo: number; x0: number; y0: number; x1: number; y1: number; widthMm: number }
/** OC-27 §4.2a: a colour region as the agent's `colour_regions` gives it (`FinishColourRegion`), in the photo's pixels. */
export interface PackColourRegion { material: string; photo: number; x0: number; y0: number; x1: number; y1: number }
export interface RefinishPack {
  /** The run folder (the one holding `summary.json`). */
  dir: string;
  runId: string;
  promptVersion: string;
  /** The chosen build's GLB path, relative to `dir`. */
  buildGlb: string;
  swatches: PackSwatch[];
  /** Metres, as the version's validation stored it (the worker frames the render on it). */
  declared: { width: number; depth: number; height: number };
  /** sha256 of `final/build.glb` (null when the pack lacks it). */
  expectedBuildSha: string | null;
  /** The version's GLB sha256 (`validation.sha256`, the worker's output). */
  expectedVersionSha: string | null;
  /** The finish report the run stored (`build_report.finish`), for comparison. */
  storedReport: unknown;
  /** OC-27 step 1: the version's exact-colour demands and releases as recorded (`build_report.colours`, `.colourReleased`). */
  colours: ColourDemand[];
  colourReleased: ColourRelease[];
  /** OC-27 §4.2a: the version's colour regions (`draft.colourRegions`; none before sc-4a). */
  colourRegions: PackColourRegion[];
  /** The base version a revision edited (`build_report.revision.baseN`); null for a first round. */
  revisionBaseN: number | null;
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The run folder: `dir` itself when it holds `summary.json`, else its only `runs/<id>/`. */
export function packRunDir(dir: string): string {
  if (existsSync(join(dir, 'summary.json'))) return dir;
  const runs = join(dir, 'runs');
  const entries = existsSync(runs) ? readdirSync(runs).filter((name) => statSync(join(runs, name)).isDirectory()) : [];
  if (entries.length !== 1) throw new Error(`${dir}: no summary.json, and not exactly one runs/<id>/ folder (${entries.length})`);
  return join(runs, entries[0]!);
}

export function readRefinishPack(dir: string, options: { buildGlb?: string } = {}): RefinishPack {
  const runDir = packRunDir(dir);
  const summary = JSON.parse(readFileSync(join(runDir, 'summary.json'), 'utf8')) as {
    run_id: string; prompt_version: string;
    versions: { n: number; draft: { swatches?: PackSwatch[]; colourRegions?: unknown }; validation?: { declared?: RefinishPack['declared']; sha256?: string };
      build_report?: { build: number; wait: string; tries: number; finish?: unknown; colours?: unknown[]; colourReleased?: unknown[]; revision?: { baseN?: unknown } | null } }[];
  };
  const version = [...summary.versions].sort((a, b) => a.n - b.n)[0];
  if (!version) throw new Error(`${runDir}: summary.json has no version`);
  const report = version.build_report;
  if (!options.buildGlb && !report) throw new Error(`${runDir}: the version has no build_report; pass the build GLB`);
  const buildGlb = options.buildGlb ?? join('builds', `b${report!.build}`, `w${report!.wait}-${report!.tries}`, 'out.glb');
  const declared = version.validation?.declared;
  if (!declared) throw new Error(`${runDir}: the version has no declared size (validation.declared)`);
  const finalBuild = join(runDir, 'final', 'build.glb');
  return {
    dir: runDir, runId: summary.run_id, promptVersion: summary.prompt_version, buildGlb,
    swatches: (version.draft.swatches ?? []).map((s) => ({ material: s.material, photo: s.photo, x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1, widthMm: s.widthMm })),
    declared: { width: declared.width, depth: declared.depth, height: declared.height },
    expectedBuildSha: existsSync(finalBuild) ? sha256(readFileSync(finalBuild)) : null,
    expectedVersionSha: version.validation?.sha256 ?? null,
    storedReport: report?.finish ?? null,
    colours: (report?.colours ?? []).map(colourDemandOf).filter((demand): demand is ColourDemand => demand !== null),
    colourReleased: (report?.colourReleased ?? []).map(colourReleaseOf).filter((release): release is ColourRelease => release !== null),
    colourRegions: finishColourRegionsOf(version.draft.colourRegions),
    revisionBaseN: typeof report?.revision?.baseN === 'number' ? report.revision.baseN : null,
  };
}

/**
 * OC-27 §4.2a: `--colour-region <material>=<photo>:<x0>,<y0>,<x1>,<y1>` as a region (what the agent's `colour_regions` would
 * give), or null when it does not read.
 */
export function parseColourRegionArg(arg: string): PackColourRegion | null {
  const match = /^([\x21-\x3c\x3e-\x7e][\x20-\x3c\x3e-\x7e]{0,63})=(\d+):(\d+),(\d+),(\d+),(\d+)$/.exec(arg);
  if (!match) return null;
  const [x0, y0, x1, y1] = match.slice(3).map(Number) as [number, number, number, number];
  return x1 > x0 && y1 > y0 ? { material: match[1]!, photo: Number(match[2]), x0, y0, x1, y1 } : null;
}

/** `photos/NN.jpg` for a 0-based index (two digits, as the evidence bundle names them). */
export const packPhotoPath = (pack: RefinishPack, index: number): string => join(pack.dir, 'photos', `${String(index).padStart(2, '0')}.jpg`);

/** OC-27 §4.2a: what the harness adds to a pack for B1: colour regions in place of the version's, and the close-up photos. */
export interface RefinishOptions {
  colourRegions?: PackColourRegion[];
  /** OC-30 step 1 (`f4` only): the library slots (resolved by a `LibraryResolver`) and the release they come from. */
  library?: AgentFinishInput['library'];
  libraryVersion?: string;
  /** Photo indices of the CLOSEUP slot (the pack does not record slots); a region on one is refused, as FINISH refuses it. */
  closeUps?: number[];
}

/**
 * The finish's input, as `AgentLoop.finishGlb` builds it for an sc-3 run with no pins and no released metals. OC-27 step 1:
 * `finish` `f2` re-finishes with B1 and B2 (absent or `f1`: the input is exactly the run's, with no `finish` key). OC-27 §4.2a:
 * under `f2` the colour regions (`options.colourRegions` when given, else the version's) and the revised materials, as FINISH.
 */
export async function refinishInput(pack: RefinishPack, finish: FinishVersion = 'f1', options: RefinishOptions = {}): Promise<AgentFinishInput> {
  const glb = new Uint8Array(readFileSync(join(pack.dir, pack.buildGlb)));
  const photos = new Map<number, Uint8Array | null>();
  const sizes = new Map<number, { width: number; height: number } | undefined>();
  // OC-30 step 1: under f4 the regions reach FINISH whether or not a swatch names their material (a library slot reads them).
  const regions = finish === 'f4' ? options.colourRegions ?? pack.colourRegions
    : finishFromF2(finish) && pack.swatches.length > 0 ? options.colourRegions ?? pack.colourRegions : [];
  for (const index of new Set([...pack.swatches.map((s) => s.photo), ...regions.map((r) => r.photo)])) {
    const path = packPhotoPath(pack, index);
    if (!existsSync(path)) { photos.set(index, null); sizes.set(index, undefined); continue; }
    const bytes = readFileSync(path);
    photos.set(index, new Uint8Array(bytes));
    const meta = await sharp(bytes).metadata();
    sizes.set(index, meta.width && meta.height ? { width: meta.width, height: meta.height } : undefined);
  }
  // `minEdgeSizes` is passed for sc-3 only (`agent-loop.ts` FINISH); an older run had none.
  const sc3 = promptVersionAtLeast(pack.promptVersion, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC3);
  // FINISH's pins and released metals (sc-3 only), on the build's own sculpt report, as `AgentLoop.finish` computes them.
  let pins: AgentFinishInput['pins'] = [];
  let metals: string[] = [];
  let revised: string[] = [];
  if (sc3 && (pack.colours.length > 0 || pack.colourReleased.length > 0)) {
    const sculpt = JSON.parse(readFileSync(join(pack.dir, pack.buildGlb.replace(/out\.glb$/, 'report.json')), 'utf8')) as Pick<PhotoModelSculptReport, 'parts'>;
    pins = colourPins(pack.colours, sculpt);
    metals = [...new Set(pack.colourReleased.flatMap((release) => (release.part !== null && (release.metal ?? release.fromMetal) !== null ? partMaterials(release.part, sculpt) : [])))];
    // OC-27 §4.2a correction 4 (`AgentLoop.finishReferences`): the version's own revision's colour changes.
    revised = [...new Set(pack.colourReleased.filter((release) => release.baseN === pack.revisionBaseN).flatMap((release) => (release.part !== null ? partMaterials(release.part, sculpt) : [])))];
  }
  const closeUps = options.closeUps ?? [];
  return {
    glb, maxBytes: PHOTO_MODEL_GLB_MAX_BYTES, ...(finishFromF2(finish) ? { finish } : {}),
    ...(finish === 'f4' && options.library && options.library.length > 0 ? { library: options.library } : {}),
    ...(finish === 'f4' && options.libraryVersion ? { libraryVersion: options.libraryVersion } : {}),
    ...(pins.length > 0 ? { pins } : {}), ...(metals.length > 0 ? { metals } : {}),
    ...(finishFromF2(finish) && revised.length > 0 ? { revised } : {}),
    ...(regions.length > 0 ? {
      colourRegions: regions.map((region) => ({
        material: region.material, photo: photos.get(region.photo) ?? null, index: region.photo, region: { x0: region.x0, y0: region.y0, x1: region.x1, y1: region.y1 },
        ...(closeUps.includes(region.photo) ? { closeUp: true } : {}),
      })),
    } : {}),
    swatches: pack.swatches.map((swatch) => {
      const minimums = sc3 ? swatchMinimums(sizes.get(swatch.photo)) : null;
      return {
        material: swatch.material, photo: photos.get(swatch.photo) ?? null, widthMm: swatch.widthMm,
        region: { x0: swatch.x0, y0: swatch.y0, x1: swatch.x1, y1: swatch.y1 },
        ...(minimums ? { minEdge: minimums.edge } : {}),
      };
    }),
  };
}

export interface RefinishResult { glb: Uint8Array; report: AgentFinishReport; sha256: string; input: AgentFinishInput }

/** FINISH on the pack's build, in this process (deterministic, as in its thread); `finish` and `options` as `refinishInput`. */
export async function refinishPack(pack: RefinishPack, finish: FinishVersion = 'f1', options: RefinishOptions = {}): Promise<RefinishResult> {
  const input = await refinishInput(pack, finish, options);
  const { glb, report } = await finishAgentGlb(input);
  return { glb, report, sha256: sha256(glb), input };
}
