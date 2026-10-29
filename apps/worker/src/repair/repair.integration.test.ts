/** Opt-in, no DB/storage. Needs an installed Blender on PATH:
 *   RUN_BLENDER_REPAIR_INTEGRATION=1 BLENDER_MODE=local pnpm --filter @keyif/worker test src/repair/repair.integration.test.ts
 *
 * 1. Synthetic fixtures (always): fixtures/generate_fixtures.py builds small GLBs with Blender itself, fixtures/manifest.json
 *    states what each must produce. For every fixture the real analyse -> repair -> re-analyse -> quality gate -> render
 *    chain runs, and fixtures/assert_repair.py asserts on the repaired model inside Blender.
 * 2. Licensed scans (optional): add REPAIR_FIXTURES_MANIFEST=/absolute/scans.json with exactly five
 *    {path, licence, provenance} entries; before/after sheets and metrics go to REPAIR_EVIDENCE_DIR (default: a temp directory).
 * Neither part approves, stores or promotes anything. Ordinary CI never invokes Blender.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DEFAULT_ASSET_BUDGET } from '@keyif/jobs';
import { inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from '../glb.js';
import { VIEWS } from './contracts.js';
import { assertRepairQuality } from './heuristic.js';

const execFileAsync = promisify(execFile);
const enabled = process.env.RUN_BLENDER_REPAIR_INTEGRATION === '1';
const here = (name: string) => fileURLToPath(new URL(`./${name}`, import.meta.url));

const expectSchema = z.object({
  strategy: z.enum(['none', 'cap_base', 'fill_holes', 'mirror_x', 'mirror_z', 'combo']),
  operations: z.array(z.string()),
  loopsBefore: z.number(),
  boundaryEdgesBefore: z.number(),
  boundaryEdgesAfter: z.number().optional(),
  newFaceCount: z.number().optional(),
  closedAfter: z.boolean().optional(),
  volume: z.number().optional(),
  addedPlane: z.object({ axis: z.enum(['x', 'y', 'z']), value: z.number(), normalSign: z.number(), area: z.number().optional() }).optional(),
  colourCode: z.string().optional(),
  patchColourLinear: z.tuple([z.number(), z.number(), z.number()]).optional(),
  blankRenderOk: z.boolean().optional(),
}).strict();
const manifestSchema = z.object({
  schemaVersion: z.literal(1), generator: z.string(), licence: z.string(), provenance: z.string(),
  fixtures: z.array(z.object({ name: z.string(), file: z.string(), description: z.string(), expect: expectSchema }).strict()).min(5),
}).strict();

async function blender(script: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('blender', ['--background', '--python-exit-code', '1', '--python', script, '--', ...args],
    { timeout: 240_000, maxBuffer: 32 * 1024 * 1024 });
  return stdout;
}

/** Same normalisation the pipeline applies before analysis. */
async function normalised(bytes: Buffer): Promise<Buffer> {
  return writeGlb(await normalizeGlb(await readGlb(bytes)));
}

/** Six real, non-blank, distinct PNGs. */
async function assertSixImages(images: Record<string, Buffer>, blankOk = false): Promise<void> {
  expect(Object.keys(images)).toEqual([...VIEWS]);
  const hashes = new Set<string>();
  for (const view of VIEWS) {
    const png = images[view]!;
    expect(png.subarray(1, 4).toString('ascii'), view).toBe('PNG');
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height], view).toEqual([256, 256]);
    let min = 255; let max = 0;
    for (const v of data) { if (v < min) min = v; if (v > max) max = v; }
    if (!blankOk) expect(max - min, `${view} render is blank`).toBeGreaterThan(8);
    hashes.add(data.toString('base64').slice(0, 4000) + data.length);
  }
  // front/back/left/right/top/bottom of an off-centre object are not all identical frames.
  if (!blankOk) expect(hashes.size).toBeGreaterThan(1);
}

describe.skipIf(!enabled)('synthetic Blender repair fixtures', () => {
  // Read synchronously at collection time so the fixtures can be enumerated into individual tests.
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(here('fixtures/manifest.json'), 'utf8')));
  let dir: string;
  let evidence: string;
  const files = new Map<string, Buffer>();

  beforeAll(async () => {
    expect(process.env.BLENDER_MODE, 'run with BLENDER_MODE=local (the assertion scripts launch the local blender binary)').toBe('local');
    dir = await mkdtemp(join(tmpdir(), 'keyif-repair-fixtures-'));
    evidence = process.env.REPAIR_EVIDENCE_DIR ?? await mkdtemp(join(tmpdir(), 'keyif-repair-evidence-'));
    const out = await blender(here('fixtures/generate_fixtures.py'), [dir]);
    const sizes = [...out.matchAll(/KEYIF_FIXTURE (\S+) (\d+)/g)].map(m => Number(m[2]));
    expect(sizes.length).toBe(manifest.fixtures.length);
    expect(sizes.reduce((a, b) => a + b, 0), 'fixtures must stay small').toBeLessThan(200 * 1024);
    for (const f of manifest.fixtures) files.set(f.name, await readFile(join(dir, f.file)));
    console.info('Repair integration evidence directory:', evidence);
  }, 300_000);

  for (const fixture of manifest.fixtures) {
    it(`${fixture.name}: ${fixture.description}`, async () => {
      const [{ analyseScan }, { repairScan }, { renderScan }] = await Promise.all([import('./analyse.js'), import('./repair.js'), import('./render.js')]);
      const want = fixture.expect;
      const input = await normalised(files.get(fixture.name)!);
      const before = await analyseScan(input);

      // Analysis facts.
      expect(before.loops.length).toBe(want.loopsBefore);
      expect(before.boundaryEdgeCount).toBe(want.boundaryEdgesBefore);
      expect(before.strategy.strategy).toBe(want.strategy);
      expect(before.operations).toEqual(want.operations);
      await writeFile(join(evidence, `${fixture.name}-before.json`), JSON.stringify(before, null, 1));

      // Six before PNGs.
      const beforeImages = await renderScan(input, before.bounds);
      await assertSixImages(beforeImages, want.blankRenderOk);
      for (const view of VIEWS) await writeFile(join(evidence, `${fixture.name}-before-${view}.png`), beforeImages[view]);

      if (want.strategy === 'none') {
        // Nothing to repair: asking Blender to repair anyway must be reported as "no safe repair", never as an output.
        await expect(repairScan(input, before)).rejects.toMatchObject({ code: 'NO_SAFE_REPAIR' });
        return;
      }

      const repaired = await repairScan(input, before);
      expect(repaired.metrics.operations).toEqual(want.operations);
      expect(repaired.metrics.newFaceCount).toBe(want.newFaceCount);
      if (want.colourCode) expect(repaired.metrics.warnings.map(w => w.code)).toContain(want.colourCode);

      // Python-level assertions inside Blender: closed boundary, base cap at y=0, source triangles unchanged, colour space.
      const sourcePath = join(dir, `${fixture.name}.normalised.glb`);
      const repairedPath = join(dir, `${fixture.name}.repaired.glb`);
      const specPath = join(dir, `${fixture.name}.spec.json`);
      const resultPath = join(evidence, `${fixture.name}-assert.json`);
      await writeFile(sourcePath, input);
      await writeFile(repairedPath, repaired.glb);
      await writeFile(specPath, JSON.stringify({ ...want, newFaceCount: repaired.metrics.newFaceCount }));
      const asserted = await blender(here('fixtures/assert_repair.py'), [sourcePath, repairedPath, specPath, resultPath]);
      expect(asserted).toContain('KEYIF_ASSERT_OK');

      // The production tail: normalise, validate, re-analyse, shared quality gate.
      const finalBytes = await normalised(repaired.glb);
      expect(validateGlb(await inspectGlb(await readGlb(finalBytes)), finalBytes.length, DEFAULT_ASSET_BUDGET)).toEqual([]);
      const after = await analyseScan(finalBytes);
      expect(after.boundaryEdgeCount).toBe(want.boundaryEdgesAfter);
      assertRepairQuality(before, after);
      // A repair that did nothing is rejected by the same gate.
      expect(() => assertRepairQuality(before, before)).toThrow('NO_IMPROVEMENT');

      // Six after PNGs in the same frame.
      const afterImages = await renderScan(finalBytes, before.bounds);
      await assertSixImages(afterImages);
      for (const view of VIEWS) await writeFile(join(evidence, `${fixture.name}-after-${view}.png`), afterImages[view]);
      await writeFile(join(evidence, `${fixture.name}-metrics.json`), JSON.stringify({ fixture: fixture.name, before, after, metrics: repaired.metrics, reviewStatus: 'ADMIN_REVIEW' }, null, 1));
    }, 600_000);
  }
});

describe.skipIf(!enabled || !process.env.REPAIR_FIXTURES_MANIFEST)('licensed five scan Blender integration', () => {
  it('writes before/after PNGs and metrics without approving or storing assets', async () => {
    const [{ analyseScan }, { repairScan }, { renderScan }] = await Promise.all([import('./analyse.js'), import('./repair.js'), import('./render.js')]);
    const fixtures = z.array(z.object({ path: z.string(), licence: z.string().min(1), provenance: z.string().min(1) }).strict())
      .length(5).parse(JSON.parse(await readFile(process.env.REPAIR_FIXTURES_MANIFEST!, 'utf8')));
    const output = process.env.REPAIR_EVIDENCE_DIR ?? await mkdtemp(join(tmpdir(), 'keyif-repair-integration-'));
    for (let i = 0; i < fixtures.length; i++) {
      const input = await normalised(await readFile(fixtures[i]!.path));
      const before = await analyseScan(input);
      const images = await renderScan(input, before.bounds);
      for (const [view, bytes] of Object.entries(images)) await writeFile(join(output, `${i}-before-${view}.png`), bytes);
      if (before.strategy.strategy === 'none') {
        await writeFile(join(output, `${i}-skip.json`), JSON.stringify({ fixture: fixtures[i], analysis: before }));
        continue;
      }
      const result = await repairScan(input, before);
      const final = await normalised(result.glb);
      const after = await analyseScan(final);
      assertRepairQuality(before, after);
      expect(validateGlb(await inspectGlb(await readGlb(final)), final.length, DEFAULT_ASSET_BUDGET)).toEqual([]);
      const afterImages = await renderScan(final, before.bounds);
      for (const [view, bytes] of Object.entries(afterImages)) await writeFile(join(output, `${i}-after-${view}.png`), bytes);
      await writeFile(join(output, `${i}-metrics.json`), JSON.stringify({ fixture: fixtures[i], before, after, metrics: result.metrics, reviewStatus: 'ADMIN_REVIEW' }));
    }
    console.info('Repair integration evidence:', output);
  }, 900_000);
});
