import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertBulkPlanBound,
  BulkStageSchema,
  bulkStageRecord,
  serializeBulkStage,
} from '@keyif/catalog-manifest/bulk-import';
import { openBulkBundle } from './bulk-bundle.js';
import { loadBulkStage, runBulkStage } from './bulk-stage.js';
import { bulkScenario, sha, type BulkScenario } from '../../test/support/bulk-scenario.js';

let dir: string;
let good: BulkScenario;
let n = 0;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cv2-05f3-stage-'));
  good = await bulkScenario({ anchors: 5, perShard: 4 });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const code = async (work: () => Promise<unknown>) => {
  try {
    await work();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
};
const open = async (s: BulkScenario) => {
  const base = join(dir, `s${n++}`);
  s.write(join(base, 'bundle'));
  return { base, out: join(base, 'out'), bundle: await openBulkBundle(join(base, 'bundle')) };
};

describe('stage --kind bulk on a multi-shard bundle (spec 5.2, 7.2)', () => {
  it('measures every anchor across the shards, writes canonical stage.json only, and binds it to the export index', async () => {
    const { bundle, out } = await open(good);
    expect(good.shardCount).toBeGreaterThanOrEqual(3);
    const bound = await runBulkStage({ bundle, verified: good.verified, outDir: out });
    expect(readdirSync(out)).toEqual(['stage.json']);
    const text = readFileSync(join(out, 'stage.json'), 'utf8');
    expect(statSync(join(out, 'stage.json')).mode & 0o777).toBe(0o600);
    expect(text).toBe(serializeBulkStage(bound.stage));
    expect(sha(Buffer.from(text))).toBe(bound.sha256);
    expect(bound.exportIndexSha256).toBe(bundle.indexSha256);
    expect(bound.stage.inputs.exportIndexSha256).toBe(bundle.indexSha256);
    expect(Object.keys(bound.stage.records).sort()).toEqual(
      good.verified.anchors.map((a) => a.modelKey).sort(),
    );
    for (const a of good.verified.anchors) {
      const record = bulkStageRecord(bound, a.modelKey);
      expect(record.heightMap.n).toBe(16);
      expect(record.heightMap.min.some((cell) => cell !== null)).toBe(true);
      expect(record.primary.sha256).toBe(a.record.primary!.sha256);
      expect(record.primary.bounds.max[1]).toBeCloseTo(a.record.primary!.bounds.max[1], 6);
      expect(record.mobile.triangles).toBe(a.record.mobile!.triangles);
    }
    expect(Object.values(bound.stage.imageFormats).every((f) => f === 'jpeg')).toBe(true);
    expect(BulkStageSchema.safeParse(bound.stage).success).toBe(true);
    // loading proves the same bytes for the same verified inputs and index
    const loaded = await loadBulkStage(out, good.verified, bundle.indexSha256);
    expect(loaded.sha256).toBe(bound.sha256);
    // and the apply contract: a plan that names these shas is applicable, any other is not
    const plan = {
      inputs: { stageSha256: bound.sha256, exportIndexSha256: bundle.indexSha256 },
    };
    expect(() => assertBulkPlanBound(plan, loaded)).not.toThrow();
    expect(() => assertBulkPlanBound({ inputs: {} }, loaded)).toThrow('plan_stage_unbound');
  });

  it('is deterministic: a second stage of the same bundle has the same sha', async () => {
    const a = await open(good);
    const b = await open(good);
    const first = await runBulkStage({ bundle: a.bundle, verified: good.verified, outDir: a.out });
    const second = await runBulkStage({ bundle: b.bundle, verified: good.verified, outDir: b.out });
    expect(first.sha256).toBe(second.sha256);
  });

  it('refuses to overwrite a stage and a stage that is not the loaded one', async () => {
    const { bundle, out } = await open(good);
    await runBulkStage({ bundle, verified: good.verified, outDir: out });
    expect(await code(() => runBulkStage({ bundle, verified: good.verified, outDir: out }))).toBe(
      'stage_exists',
    );
    expect(
      await code(() => loadBulkStage(out, good.verified, sha(Buffer.from('other index')))),
    ).toBe('stage_inputs_mismatch');
    expect(
      await code(() =>
        loadBulkStage(
          out,
          { ...good.verified, anchors: good.verified.anchors.slice(1) },
          bundle.indexSha256,
        ),
      ),
    ).toBe('stage_records_mismatch');
    expect(
      await code(() => loadBulkStage(join(out, 'nowhere'), good.verified, bundle.indexSha256)),
    ).toBe('stage_missing');
    // another encoding of the same content is not the stage that was measured
    const raw = JSON.parse(readFileSync(join(out, 'stage.json'), 'utf8'));
    writeFileSync(join(out, 'stage.json'), JSON.stringify(raw, null, 2));
    expect(await code(() => loadBulkStage(out, good.verified, bundle.indexSha256))).toBe(
      'stage_not_canonical',
    );
    writeFileSync(join(out, 'stage.json'), '{"schemaVersion":1}');
    expect(await code(() => loadBulkStage(out, good.verified, bundle.indexSha256))).toBe(
      'stage_invalid',
    );
  });

  it('writes nothing when the bundle is for other anchors or a manifest fact differs from the file', async () => {
    const wrongAnchors = await open(good);
    expect(
      await code(() =>
        runBulkStage({
          bundle: wrongAnchors.bundle,
          verified: { ...good.verified, anchors: good.verified.anchors.slice(1) },
          outDir: wrongAnchors.out,
        }),
      ),
    ).toBe('bundle_anchor_set_mismatch');
    expect(() => readdirSync(wrongAnchors.out)).toThrow();
    for (const [label, tamper, expected] of [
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
        'image width',
        (r: { images: { width: number }[] }) => (r.images[1]!.width = 999),
        /^facts_mismatch:.*:image$/,
      ],
    ] as const) {
      const bad = await bulkScenario({
        anchors: 3,
        perShard: 3,
        tamperFacts: (record, index) => index === 0 && tamper(record as never),
      });
      const o = await open(bad);
      expect(
        await code(() => runBulkStage({ bundle: o.bundle, verified: bad.verified, outDir: o.out })),
        label,
      ).toMatch(expected);
      expect(() => readdirSync(o.out), label).toThrow();
    }
  });

  it('refuses a pending mobile: a bulk record never defers it to the worker', async () => {
    const pending = await bulkScenario({
      anchors: 3,
      perShard: 3,
      tamperFacts: (record, index) => {
        if (index === 0)
          (record as { mobile: unknown }).mobile = { derivation: 'worker', reason: 'BOUNDS_DRIFT' };
      },
    });
    const o = await open(pending);
    expect(
      await code(() =>
        runBulkStage({ bundle: o.bundle, verified: pending.verified, outDir: o.out }),
      ),
    ).toBe('mobile_derivation_pending');
    expect(() => readdirSync(o.out)).toThrow();
  });
});

describe('M3: the staged image formats agree with the export index', () => {
  it('loadBulkStage with the index refuses a format the index does not record', async () => {
    const { bundle, out } = await open(good);
    const bound = await runBulkStage({ bundle, verified: good.verified, outDir: out });
    expect((await loadBulkStage(out, good.verified, bundle.indexSha256, bundle.index)).sha256).toBe(
      bound.sha256,
    );
    const first = Object.keys(bound.stage.imageFormats)[0]!;
    const wrongFormat = {
      files: { ...bundle.index.files, [first]: { ...bundle.index.files[first]!, format: 'png' } },
    };
    expect(
      await code(() => loadBulkStage(out, good.verified, bundle.indexSha256, wrongFormat)),
    ).toBe('stage_image_format_mismatch');
    const missing = {
      files: Object.fromEntries(Object.entries(bundle.index.files).filter(([k]) => k !== first)),
    };
    expect(await code(() => loadBulkStage(out, good.verified, bundle.indexSha256, missing))).toBe(
      'stage_image_format_mismatch',
    );
    const wrongKind = {
      files: {
        ...bundle.index.files,
        [first]: { ...bundle.index.files[first]!, kind: 'glb' as const },
      },
    };
    expect(await code(() => loadBulkStage(out, good.verified, bundle.indexSha256, wrongKind))).toBe(
      'stage_image_format_mismatch',
    );
  });
});
