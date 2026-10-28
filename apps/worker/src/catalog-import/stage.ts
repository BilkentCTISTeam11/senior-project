/**
 * CV2-05b-3 `stage` and `generate`: stage measures the bundle, derives the pending mobile files and writes
 * `out/stage.json` plus `out/derived/<sha256>.glb`; generate merges that into the committed seed metadata.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { parseStrictJson, sha256, stableJson } from '@keyif/catalog-manifest';
import {
  buildSeedHeightMaps,
  buildSeedMetadataFile,
  deriveSeedMetadata,
  pinSeedMetadataSource,
  SEED_METADATA_MAX_BYTES,
  serializeHeightMaps,
  serializeSeedMetadata,
  StageSchema,
  type Stage,
  type VerifiedSeedInputs,
} from '@keyif/catalog-manifest/seed-import';
import { verifyBundle, type Bundle } from './bundle.js';
import { deriveMobiles, type MobileBuilder, buildMobile } from './derive-mobile.js';
import { ensurePrivateDir, readRegular, writeNewFile } from './fsutil.js';
import { measureBundle } from './measure.js';

export interface StageOutput {
  stage: Stage;
  derivedFiles: { sha256: string; path: string; bytes: number }[];
}

export async function runStage(input: {
  bundle: Bundle;
  verified: VerifiedSeedInputs;
  outDir: string;
  build?: MobileBuilder;
}): Promise<StageOutput> {
  const { bundle, verified, outDir } = input;
  // A second run must not half-overwrite a stage: refuse before doing any work (clear `out/` deliberately).
  if (existsSync(join(outDir, 'stage.json'))) throw new Error('stage_exists');
  const checked = verifyBundle(bundle, verified);
  const measured = await measureBundle(bundle, verified);
  const derived = await deriveMobiles(bundle, verified, input.build ?? buildMobile);
  await ensurePrivateDir(join(outDir, 'derived'));
  const records = { ...measured.records };
  const derivedFacts: Stage['derived'] = {};
  const derivedFiles: StageOutput['derivedFiles'] = [];
  for (const d of derived) {
    records[d.modelKey] = { ...records[d.modelKey]!, mobile: { sha256: d.sha256, bytes: d.bytes } };
    derivedFacts[d.modelKey] = {
      sha256: d.sha256,
      bytes: d.bytes,
      triangles: d.triangles,
      maxTexturePx: d.maxTexturePx,
      bounds: d.bounds,
    };
    const path = join(outDir, 'derived', `${d.sha256}.glb`);
    // Exclusive: derived bytes can differ between machines, so an existing different file is an error.
    try {
      await writeNewFile(path, d.buffer);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (sha256(await readRegular(path)) !== d.sha256)
        throw new Error('derived_exists_different', { cause: error });
    }
    derivedFiles.push({ sha256: d.sha256, path, bytes: d.bytes });
  }
  const stage = StageSchema.parse({
    schemaVersion: 1,
    inputs: {
      manifestsSha256: verified.hashes.manifests,
      registrySha256: verified.hashes.registry,
      reportSha256: verified.hashes.report,
      defaultsSha256: verified.hashes.defaults,
      bundleSha256: bundle.tarSha256,
    },
    records,
    derived: derivedFacts,
    imageFormats: { ...checked.imageFormats, ...measured.imageFormats },
  });
  await writeNewFile(join(outDir, 'stage.json'), JSON.stringify(stage, null, 2) + '\n');
  return { stage, derivedFiles };
}

/** Loads `stage.json` and proves it belongs to these verified inputs and that every derived file is intact. */
export async function loadStage(
  outDir: string,
  verified: VerifiedSeedInputs,
): Promise<StageOutput> {
  const raw = await readRegular(join(outDir, 'stage.json'), 32 * 1024 * 1024).catch((error) => {
    throw new Error('stage_missing', { cause: error });
  });
  const stage = StageSchema.parse(parseStrictJson(raw.toString('utf8')));
  const same =
    stage.inputs.manifestsSha256 === verified.hashes.manifests &&
    stage.inputs.registrySha256 === verified.hashes.registry &&
    stage.inputs.reportSha256 === verified.hashes.report &&
    stage.inputs.defaultsSha256 === verified.hashes.defaults;
  if (!same) throw new Error('stage_inputs_mismatch');
  if (
    Object.keys(stage.records).length !== verified.selected.length ||
    verified.selected.some((s) => !stage.records[s.modelKey])
  )
    throw new Error('stage_records_mismatch');
  const derivedFiles: StageOutput['derivedFiles'] = [];
  for (const d of Object.values(stage.derived)) {
    const path = join(outDir, 'derived', `${d.sha256}.glb`);
    const bytes = await readRegular(path).catch((error) => {
      throw new Error('stage_derived_mismatch', { cause: error });
    });
    if (bytes.length !== d.bytes || sha256(bytes) !== d.sha256)
      throw new Error('stage_derived_mismatch');
    derivedFiles.push({ sha256: d.sha256, path, bytes: d.bytes });
  }
  return { stage, derivedFiles };
}

export const derivedMobileOf = (stage: Stage) =>
  Object.fromEntries(
    Object.entries(stage.derived).map(([k, d]) => [k, { sha256: d.sha256, bytes: d.bytes }]),
  );

export interface GenerateResult {
  metadataPath: string;
  heightMapsPath: string;
  bytes: number;
  heightMapBytes: number;
  sha256: string;
  heightMapsSha256: string;
  pinned: boolean;
  records: number;
}
/**
 * Writes the committed files under `<repo>/packages/catalog-manifest/data/`: `seed-v2-metadata.json` and the sibling
 * `seed-v2-heightmaps.json` (split because together they exceed the 1.5 MB cap each file has), and rewrites the two
 * marked pin lines of `src/seed-import.ts`. Refuses to overwrite either file (a regeneration is a reviewed, deliberate
 * act: delete the old files in the same commit) and refuses a file over the cap before anything is written.
 */
export async function generateMetadata(input: {
  verified: VerifiedSeedInputs;
  stage: Stage;
  repoRoot: string;
}): Promise<GenerateResult> {
  const { verified, stage, repoRoot } = input;
  const pure = deriveSeedMetadata(verified, stage.imageFormats);
  const file = buildSeedMetadataFile(pure, stage);
  const text = serializeSeedMetadata(file);
  const mapsText = serializeHeightMaps(buildSeedHeightMaps(pure, stage));
  const bytes = Buffer.byteLength(text);
  const heightMapBytes = Buffer.byteLength(mapsText);
  if (bytes > SEED_METADATA_MAX_BYTES || heightMapBytes > SEED_METADATA_MAX_BYTES)
    throw new Error('seed_metadata_too_large');
  const pkg = join(repoRoot, 'packages', 'catalog-manifest');
  const sourcePath = join(pkg, 'src', 'seed-import.ts');
  const source = await readFile(sourcePath, 'utf8');
  const digest = sha256(text);
  const mapsDigest = sha256(mapsText);
  // Dry-run the pin rewrite before creating any data file so a missing marker leaves nothing behind.
  const pinnedSource = pinSeedMetadataSource(source, digest, mapsDigest);
  const metadataPath = join(pkg, 'data', 'seed-v2-metadata.json');
  const heightMapsPath = join(pkg, 'data', 'seed-v2-heightmaps.json');
  if (existsSync(metadataPath) || existsSync(heightMapsPath)) throw new Error('generate_exists');
  await writeNewFile(metadataPath, text);
  await writeNewFile(heightMapsPath, mapsText);
  await writeRewritten(sourcePath, pinnedSource);
  return {
    metadataPath,
    heightMapsPath,
    bytes,
    heightMapBytes,
    sha256: digest,
    heightMapsSha256: mapsDigest,
    pinned: true,
    records: file.records.length,
  };
}
/** Atomic replace: write a sibling temp file, then rename over the target. */
async function writeRewritten(path: string, text: string) {
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, text, { flag: 'wx' });
  await rename(temp, path);
}

/**
 * `generate` re-check (review m1): the stage belongs to this very bundle, the bundle still matches the manifests, and
 * the bundle-dependent measurements (height maps, mobile facts, image formats) reproduce. One more pass over the bundle.
 */
export async function recheckStage(
  bundle: Bundle,
  verified: VerifiedSeedInputs,
  stage: Stage,
): Promise<void> {
  if (stage.inputs.bundleSha256 !== bundle.tarSha256) throw new Error('stage_bundle_mismatch');
  const checked = verifyBundle(bundle, verified);
  const measured = await measureBundle(bundle, verified);
  for (const selected of verified.selected) {
    const staged = stage.records[selected.modelKey];
    const again = measured.records[selected.modelKey];
    if (!staged || !again || stableJson(staged.heightMap) !== stableJson(again.heightMap))
      throw new Error('stage_measure_mismatch');
    // A's own mobile files are measured; derived ones are checked by `loadStage` (hash of the stored file).
    if (!selected.mobilePending && stableJson(staged.mobile) !== stableJson(again.mobile))
      throw new Error('stage_measure_mismatch');
  }
  const formats = { ...checked.imageFormats, ...measured.imageFormats };
  if (stableJson(stage.imageFormats) !== stableJson(formats))
    throw new Error('stage_measure_mismatch');
}
