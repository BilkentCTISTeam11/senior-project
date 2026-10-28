import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256 } from '@keyif/catalog-manifest';
import {
  buildSeedHeightMaps,
  buildSeedMetadataFile,
  deriveSeedMetadata,
  loadSeedMetadata,
  serializeHeightMaps,
  serializeSeedMetadata,
  verifySeedInputs,
  type SeedImportPins,
} from '@keyif/catalog-manifest/seed-import';
import { openBundle } from './bundle.js';
import { deriveMobiles } from './derive-mobile.js';
import { generateMetadata, loadStage, recheckStage, runStage } from './stage.js';
import { measureBundle } from './measure.js';
import { realScenario, type RealScenario } from '../../test/support/bundle-scenario.js';
import { variant } from '../../test/support/glb-variants.js';

let dir: string;
let good: RealScenario;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cv2-05b3-stage-'));
  good = await realScenario();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const fresh = (name: string) => {
  const path = join(dir, name);
  return path;
};
const code = async (work: () => Promise<unknown>) => {
  try {
    await work();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
};
const open = async (s: RealScenario, name: string) => {
  const scratch = fresh(name);
  s.writeScratch(scratch);
  return {
    scratch,
    bundle: await openBundle(join(scratch, 'bundle', 'seed-export.tar')),
    verified: verifySeedInputs(s.s.bytes, s.s.pins, s.s.data),
  };
};

describe('measure (F8, F18)', () => {
  it('re-measures every model and image and stores the manifest values, plus a valid height map', async () => {
    const { bundle, verified } = await open(good, 'measure');
    const result = await measureBundle(bundle, verified);
    expect(Object.keys(result.records)).toHaveLength(3);
    expect(result.measured.models).toBe(5); // 3 primaries + 2 own mobiles
    expect(result.measured.images).toBe(6);
    expect(result.imageFormats).toEqual(good.imageFormats);
    for (const r of Object.values(result.records)) expect(r.heightMap.n).toBe(16);
  });
  it.each([
    [
      'triangles',
      (r: { primary?: { triangles: number } }) => (r.primary!.triangles += 1),
      /^facts_mismatch:.*:primary\.triangles$/,
    ],
    [
      'bounds',
      (r: { primary?: { bounds: { max: number[] } } }) => (r.primary!.bounds.max[1]! += 1e-3),
      /^facts_mismatch:.*:primary\.bounds_max$/,
    ],
    [
      'texture px',
      (r: { primary?: { maxTexturePx: number } }) => (r.primary!.maxTexturePx += 1),
      /^facts_mismatch:.*:primary\.maxTexturePx$/,
    ],
    [
      'image width',
      (r: { images: { width: number }[] }) => (r.images[0]!.width = 999),
      /^facts_mismatch:.*:image$/,
    ],
  ])('refuses a manifest whose %s differs from the file', async (label, tamper, expected) => {
    const bad = await realScenario({ tamperFacts: tamper as never });
    const { bundle, verified } = await open(bad, `facts-${label.replace(/\W/g, '')}`);
    expect(await code(() => measureBundle(bundle, verified))).toMatch(expected);
  });
  it('accepts a float bound difference inside 1e-6 and refuses one outside', async () => {
    const ok = await realScenario({ tamperFacts: (r) => (r.primary!.bounds.max[1]! += 5e-7) });
    const { bundle, verified } = await open(ok, 'eps-ok');
    await expect(measureBundle(bundle, verified)).resolves.toBeDefined();
    const bad = await realScenario({ tamperFacts: (r) => (r.primary!.bounds.max[1]! += 2e-6) });
    const second = await open(bad, 'eps-bad');
    expect(await code(() => measureBundle(second.bundle, second.verified))).toMatch(/bounds_max/);
  });
  it('refuses an image whose index format differs from the decoded one', async () => {
    const bad = await realScenario({
      tamperIndex: (index) => {
        for (const entry of Object.values(index.files))
          if (entry.format === 'jpeg') entry.format = 'png';
      },
    });
    const { bundle, verified } = await open(bad, 'format');
    expect(await code(() => measureBundle(bundle, verified))).toMatch(/^image_format_mismatch:/);
  });
});

describe('derive-mobile (D7, F8)', () => {
  const dims = { width: 0.6, depth: 0.58, height: 0.85 }; // the SAM washer
  it('derives, measures and gates the pending mobile with the production builder', async () => {
    const { bundle, verified } = await open(good, 'derive-ok');
    const derived = await deriveMobiles(bundle, verified);
    expect(derived).toHaveLength(1);
    expect(derived[0]!.triangles).toBeLessThanOrEqual(25_000);
    expect(derived[0]!.maxTexturePx).toBeLessThanOrEqual(1024);
    expect(derived[0]!.sha256).toBe(sha256(derived[0]!.buffer));
  });
  it.each([
    ['triangles', 'mobile_triangles'],
    ['texture', 'mobile_texture'],
    ['unreadable_texture', 'unreadable_texture'],
    ['no_material', 'mobile_pbr_missing'],
    ['origin', 'mobile_origin'],
    ['bounds', 'mobile_bounds_mismatch'],
    ['no_geometry', 'mobile_no_geometry'],
  ])(
    'reports %s as %s (every assetFactsViolations code, with the model id)',
    async (kind, violation) => {
      const { bundle, verified } = await open(good, `derive-${kind}`);
      const bad = await variant(kind, dims);
      expect(await code(() => deriveMobiles(bundle, verified, async () => bad))).toBe(
        `mobile_derivation_failed:washer-front-white:${violation}`,
      );
    },
  );
  it('reports the over-budget file size (mobile_bytes) as a measure failure under the read cap', async () => {
    const { bundle, verified } = await open(good, 'derive-bytes');
    const big = await variant('bytes', dims);
    expect(big.length).toBeGreaterThan(5 * 1024 * 1024);
    const outcome = await code(() => deriveMobiles(bundle, verified, async () => big));
    expect(outcome).toMatch(
      /^mobile_derivation_failed:washer-front-white:(mobile_bytes|measure_failed)$/,
    );
  });
  it('reports a builder crash and refuses non-GLB output', async () => {
    const { bundle, verified } = await open(good, 'derive-crash');
    expect(
      await code(() =>
        deriveMobiles(bundle, verified, async () => {
          throw new Error('boom /secret/path');
        }),
      ),
    ).toBe('mobile_derivation_failed:washer-front-white:build_failed');
    expect(
      await code(() => deriveMobiles(bundle, verified, async () => Buffer.from('not a glb'))),
    ).toBe('mobile_derivation_failed:washer-front-white:measure_failed');
  });
});

describe('stage and generate on a synthetic bundle', () => {
  it('writes stage.json and the derived file, and loadStage proves them', async () => {
    const { bundle, verified, scratch } = await open(good, 'stage');
    const out = join(scratch, 'out');
    const { stage, derivedFiles } = await runStage({ bundle, verified, outDir: out });
    expect(Object.keys(stage.derived)).toHaveLength(1);
    expect(stage.inputs.bundleSha256).toBe(bundle.tarSha256);
    expect(readdirSync(join(out, 'derived'))).toEqual([`${derivedFiles[0]!.sha256}.glb`]);
    const loaded = await loadStage(out, verified);
    expect(loaded.stage).toEqual(stage);
    // Exclusive: a second stage into the same directory refuses to overwrite stage.json.
    expect(await code(() => runStage({ bundle, verified, outDir: out }))).toBe('stage_exists');
    // A changed derived file or foreign inputs are caught on load.
    writeFileSync(derivedFiles[0]!.path, Buffer.from('tampered'));
    expect(await code(() => loadStage(out, verified))).toBe('stage_derived_mismatch');
  });
  it('loadStage refuses stage output of other inputs', async () => {
    const { bundle, verified, scratch } = await open(good, 'stage-other');
    await runStage({ bundle, verified, outDir: join(scratch, 'out') });
    const other = verifySeedInputs(good.s.bytes, good.s.pins, good.s.data);
    const forged = { ...other, hashes: { ...other.hashes, manifests: 'f'.repeat(64) } };
    expect(await code(() => loadStage(join(scratch, 'out'), forged))).toBe('stage_inputs_mismatch');
  });
  it('generate is deterministic, writes the metadata and the pin, and the result loads (synthetic repo)', async () => {
    const { bundle, verified, scratch } = await open(good, 'generate');
    const out = join(scratch, 'out');
    const { stage } = await runStage({ bundle, verified, outDir: out });
    const repo = join(dir, 'repo-generate');
    const pkg = join(repo, 'packages', 'catalog-manifest');
    const { mkdirSync, copyFileSync } = await import('node:fs');
    mkdirSync(join(pkg, 'data'), { recursive: true });
    mkdirSync(join(pkg, 'src'), { recursive: true });
    const realSource = new URL(
      '../../../../packages/catalog-manifest/src/seed-import.ts',
      import.meta.url,
    );
    copyFileSync(realSource, join(pkg, 'src', 'seed-import.ts'));
    const result = await generateMetadata({ verified, stage, repoRoot: repo });
    const text = readFileSync(result.metadataPath, 'utf8');
    expect(result.sha256).toBe(sha256(text));
    expect(result.records).toBe(3);
    const mapsText = readFileSync(result.heightMapsPath, 'utf8');
    expect(result.heightMapsSha256).toBe(sha256(mapsText));
    const pinnedSource = readFileSync(join(pkg, 'src', 'seed-import.ts'), 'utf8');
    expect(pinnedSource).toContain(`seedMetadataSha256: '${result.sha256}',`);
    expect(pinnedSource).toContain(`seedHeightMapsSha256: '${result.heightMapsSha256}',`);
    // Same inputs, same bytes.
    const again = buildSeedMetadataFile(deriveSeedMetadata(verified, stage.imageFormats), stage);
    expect(text).toBe(serializeSeedMetadata(again));
    expect(mapsText).toBe(
      serializeHeightMaps(
        buildSeedHeightMaps(deriveSeedMetadata(verified, stage.imageFormats), stage),
      ),
    );
    // The produced file loads under pins that carry its sha (what the committed pin enables).
    const pins: SeedImportPins = {
      ...good.s.pins,
      seedMetadataSha256: result.sha256,
      seedHeightMapsSha256: result.heightMapsSha256,
    };
    const loaded = loadSeedMetadata(text, pins, good.s.data, mapsText);
    expect(loaded.file.records).toHaveLength(3);
    // No private data in the committed file.
    expect(text).not.toMatch(/"private_?name"|receipt|a09\/|\/home\/|renoda-veri|Rivet/i);
    // Refuses to overwrite an existing file, and leaves the source untouched on a missing marker.
    expect(await code(() => generateMetadata({ verified, stage, repoRoot: repo }))).toBe(
      'generate_exists',
    );
    const noMarker = join(dir, 'repo-nomarker');
    const pkg2 = join(noMarker, 'packages', 'catalog-manifest');
    mkdirSync(join(pkg2, 'data'), { recursive: true });
    mkdirSync(join(pkg2, 'src'), { recursive: true });
    writeFileSync(join(pkg2, 'src', 'seed-import.ts'), 'export {};\n');
    expect(await code(() => generateMetadata({ verified, stage, repoRoot: noMarker }))).toBe(
      'pin_marker_missing',
    );
    expect(existsSync(join(pkg2, 'data', 'seed-v2-metadata.json'))).toBe(false);
  });
});

describe('generate re-check (review m1)', () => {
  it('refuses a stage of another bundle, and a stage whose measurements do not reproduce', async () => {
    const { bundle, verified, scratch } = await open(good, 'recheck');
    const { stage } = await runStage({ bundle, verified, outDir: join(scratch, 'out') });
    await expect(recheckStage(bundle, verified, stage)).resolves.toBeUndefined();
    const other = structuredClone(stage);
    other.inputs.bundleSha256 = 'f'.repeat(64);
    expect(await code(() => recheckStage(bundle, verified, other))).toBe('stage_bundle_mismatch');
    const edited = structuredClone(stage);
    const key = Object.keys(edited.records)[0]!;
    edited.records[key]!.heightMap.max[0] = 0.77;
    expect(await code(() => recheckStage(bundle, verified, edited))).toBe('stage_measure_mismatch');
    const formats = structuredClone(stage);
    formats.imageFormats[Object.keys(formats.imageFormats)[0]!] = 'webp';
    expect(await code(() => recheckStage(bundle, verified, formats))).toBe(
      'stage_measure_mismatch',
    );
  });
});
