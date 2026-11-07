import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SeedObject } from '@keyif/catalog-manifest/seed-import';
import type { BulkImportPlan } from '@keyif/catalog-manifest/bulk-import';
import { openBulkBundle } from './bulk-bundle.js';
import { chunkObjects, uploadBulk } from './bulk.js';
import type { BulkSet } from './bulk-set.js';
import { runBulkStage } from './bulk-stage.js';
import { resolveProfile } from './profile.js';
import { connectStore } from './target.js';
import { classifyObjectsParallel, UPLOAD_CONCURRENCY_CAP, uploadObjects } from './upload.js';
import { startFakeS3, type FakeS3 } from '../../test/support/fake-s3.js';
import { bulkScenario, sha, type BulkScenario } from '../../test/support/bulk-scenario.js';

const env = (s3: FakeS3) => ({
  DATABASE_URL: 'postgres://t:t@127.0.0.1:5432/keyif_catalog_e2e',
  S3_ENDPOINT: s3.url,
  S3_BUCKET: 'keyif-catalog',
  S3_ACCESS_KEY_ID: 'test',
  S3_SECRET_ACCESS_KEY: 'test',
  ASSET_PUBLIC_URL: `${s3.url}/keyif-catalog`,
});
const code = async (work: () => Promise<unknown>) => {
  try {
    await work();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
};

let s3: FakeS3;
let dir: string;
beforeAll(async () => {
  s3 = await startFakeS3('keyif-catalog');
  dir = mkdtempSync(join(tmpdir(), 'cv2-05f3-upload-'));
});
afterAll(async () => {
  await s3.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  s3.objects.clear();
  s3.log.length = 0;
  Object.assign(s3.options, { enforceConditional: true, notImplementedConditional: false });
});
/** A store whose in-flight request count is observed. */
function observed() {
  const store = connectStore(resolveProfile(env(s3), 'e2e'), env(s3));
  const state = { inFlight: 0, max: 0, calls: 0 };
  const send = store.client.send.bind(store.client) as (c: unknown) => Promise<unknown>;
  (store.client as unknown as { send: typeof send }).send = async (command: unknown) => {
    state.inFlight++;
    state.calls++;
    state.max = Math.max(state.max, state.inFlight);
    try {
      return await send(command);
    } finally {
      state.inFlight--;
    }
  };
  return { store, state };
}
const objectsOf = (n: number, prefix = 'products/p'): (SeedObject & { body: Buffer })[] =>
  Array.from({ length: n }, (_, i) => {
    const body = Buffer.from(`object ${prefix} ${i}`);
    return {
      key: `${prefix}${String(i).padStart(3, '0')}/assets/a.glb`,
      sha256: sha(body),
      bytes: body.length,
      contentType: 'model/gltf-binary',
      body,
    };
  });

describe('bulk upload (spec 4.8, 7.2)', () => {
  it('classifies and uploads under ONE cap of 8, resumes by skipping equal objects and records every key', async () => {
    const { store, state } = observed();
    const list = objectsOf(60);
    const bytesOf = async (o: SeedObject) => list.find((x) => x.key === o.key)!.body;
    const first = await uploadObjects(store, list, bytesOf, { yes: true, bulk: true });
    expect(first).toMatchObject({ objects: 60, uploaded: 60, equal: 0 });
    expect(state.max).toBeGreaterThan(1);
    expect(state.max).toBeLessThanOrEqual(UPLOAD_CONCURRENCY_CAP);
    expect(first.detail!.keys).toHaveLength(60);
    expect(first.detail!.keys.every((k) => k.state === 'uploaded')).toBe(true);
    // resume = rerun: nothing is written again
    const puts = s3.log.filter((r) => r.method === 'PUT').length;
    const second = await uploadObjects(store, list, bytesOf, { yes: true, bulk: true });
    expect(second).toMatchObject({ uploaded: 0, equal: 60 });
    expect(second.detail!.keys.every((k) => k.state === 'equal')).toBe(true);
    expect(s3.log.filter((r) => r.method === 'PUT').length).toBe(puts);
    // a concurrency request above the cap is clamped
    const clamped = observed();
    await classifyObjectsParallel(clamped.store, list, 1000);
    expect(clamped.state.max).toBeLessThanOrEqual(UPLOAD_CONCURRENCY_CAP);
  });

  it('stops on an object with other bytes, before it writes anything, and never deletes or lists', async () => {
    const { store } = observed();
    const list = objectsOf(20);
    const bytesOf = async (o: SeedObject) => list.find((x) => x.key === o.key)!.body;
    s3.objects.set(list[7]!.key, {
      body: Buffer.from('somebody else'),
      contentType: 'model/gltf-binary',
      cacheControl: '',
      sha256: sha(Buffer.from('somebody else')),
    });
    expect(await code(() => uploadObjects(store, list, bytesOf, { yes: true, bulk: true }))).toBe(
      'object_exists_different',
    );
    expect(s3.log.some((r) => r.method === 'PUT')).toBe(false);
    expect(s3.objects.get(list[7]!.key)!.body.toString()).toBe('somebody else');
    expect(await code(() => uploadObjects(store, list, bytesOf, { yes: false, bulk: true }))).toBe(
      'mutation_ack_required',
    );
    // after the conflict is gone the same call completes
    s3.objects.delete(list[7]!.key);
    expect((await uploadObjects(store, list, bytesOf, { yes: true, bulk: true })).uploaded).toBe(
      20,
    );
    expect(s3.log.filter((r) => r.method === 'DELETE')).toEqual([]);
    expect(s3.log.filter((r) => r.method === 'GET')).toEqual([]);
    for (const r of s3.log) expect(['HEAD', 'PUT']).toContain(r.method);
  });

  it('a failing object stops the run (no further writes) and reports the failure', async () => {
    const { store } = observed();
    const list = objectsOf(30);
    let served = 0;
    const bytesOf = async (o: SeedObject) => {
      if (++served === 5) throw new Error('upload_source_mismatch');
      return list.find((x) => x.key === o.key)!.body;
    };
    expect(await code(() => uploadObjects(store, list, bytesOf, { yes: true, bulk: true }))).toBe(
      'upload_source_mismatch',
    );
    expect(s3.log.filter((r) => r.method === 'PUT').length).toBeLessThan(30);
  });
});

describe('uploadBulk over real shards (per-chunk summaries)', () => {
  let scenario: BulkScenario;
  let set: BulkSet;
  let plan: BulkImportPlan;
  const scratch = () => join(dir, 'scratch');
  beforeAll(async () => {
    scenario = await bulkScenario({ anchors: 5, perShard: 4 });
    const base = scratch();
    scenario.write(join(base, 'bundle'));
    const bundle = await openBulkBundle(join(base, 'bundle'));
    const stage = await runBulkStage({
      bundle,
      verified: scenario.verified,
      outDir: join(base, 'out'),
    });
    // A hand-made plan: two chunks over the anchors' real files (the planner itself is covered in the manifest package).
    const anchors = scenario.verified.anchors;
    const objectOf = (key: string, hash: string): SeedObject => ({
      key,
      sha256: hash,
      bytes: scenario.files.get(hash)!.length,
      contentType: scenario.index.get(hash)!.kind === 'glb' ? 'model/gltf-binary' : 'image/jpeg',
    });
    const seen = new Map<string, SeedObject>();
    const records = anchors.map((a, i) => {
      const files = [
        a.record.primary!.sha256,
        (a.record.mobile as { sha256: string }).sha256,
        ...a.images.map((image) => image.sha256),
      ];
      const keys = files.map((h) => `products/${a.modelKey.slice(-6)}/${h.slice(0, 16)}`);
      files.forEach((h, k) => seen.set(keys[k]!, objectOf(keys[k]!, h)));
      return {
        productKey: a.productKey,
        modelKey: a.modelKey,
        chunk: i < 2 ? 0 : 1,
        class: 'CREATE',
        objectKeys: { primary: keys[0]!, mobile: keys[1]!, images: keys.slice(2) },
      };
    });
    plan = {
      inputs: { stageSha256: stage.sha256, exportIndexSha256: stage.exportIndexSha256 },
      records,
      chunks: [{ index: 0 }, { index: 1 }],
      uploadPlan: [...seen.values()].sort((a, b) => (a.key < b.key ? -1 : 1)),
    } as unknown as BulkImportPlan;
    set = {
      verified: scenario.verified,
      stage,
      records: new Map(),
      manifestPartSha256: sha(Buffer.from('m')),
      index: bundle.index,
      scratch: base,
    } as unknown as BulkSet;
  });

  it('uploads chunk by chunk from the shards, writes out/upload-KKK.json and resumes', async () => {
    const { store } = observed();
    expect(chunkObjects(plan, 0).length + chunkObjects(plan, 1).length).toBeGreaterThanOrEqual(
      plan.uploadPlan.length,
    );
    const one = await uploadBulk(store, set, plan, {
      yes: true,
      chunk: 1,
      outDir: join(scratch(), 'out'),
    });
    expect(one.chunks.map((c) => c.chunk)).toEqual([1]);
    expect(readdirSync(join(scratch(), 'out')).filter((f) => f.startsWith('upload-'))).toEqual([
      'upload-001.json',
    ]);
    const all = await uploadBulk(store, set, plan, { yes: true, outDir: join(scratch(), 'out') });
    expect(all.chunks.map((c) => c.chunk)).toEqual([0, 1]);
    expect(all.chunks[1]!.uploaded).toBe(0); // chunk 1 was already there: resume skips equal objects
    expect(all.objects).toBe(all.chunks.reduce((n, c) => n + c.objects, 0));
    const summary = JSON.parse(readFileSync(join(scratch(), 'out', 'upload-000.json'), 'utf8'));
    expect(summary.keys.length).toBe(all.chunks[0]!.objects);
    expect(
      summary.keys.every((k: { state: string }) => ['uploaded', 'equal'].includes(k.state)),
    ).toBe(true);
    expect(typeof summary.durationMs).toBe('number');
    // every object of the plan is in the bucket with its bytes and sha256 metadata
    for (const object of plan.uploadPlan) {
      const stored = s3.objects.get(object.key)!;
      expect(sha(stored.body)).toBe(object.sha256);
      expect(stored.sha256).toBe(object.sha256);
    }
    expect(s3.log.filter((r) => ['DELETE', 'GET'].includes(r.method))).toEqual([]);
  });

  it('refuses a plan that does not name this stage, another chunk, a stage that disagrees with the index, and a missing ack', async () => {
    const { store } = observed();
    const out = join(scratch(), 'out');
    const unbound = {
      ...plan,
      inputs: { ...plan.inputs, stageSha256: sha(Buffer.from('x')) },
    } as BulkImportPlan;
    expect(await code(() => uploadBulk(store, set, unbound, { yes: true, outDir: out }))).toBe(
      'plan_stage_mismatch',
    );
    expect(
      await code(() => uploadBulk(store, set, plan, { yes: true, chunk: 9, outDir: out })),
    ).toBe('invalid_arguments');
    expect(await code(() => uploadBulk(store, set, plan, { yes: false, outDir: out }))).toBe(
      'mutation_ack_required',
    );
    // M3: a staged format that the index does not record
    const first = Object.keys(set.stage.stage.imageFormats)[0]!;
    const wrong = {
      ...set,
      stage: {
        ...set.stage,
        stage: {
          ...set.stage.stage,
          imageFormats: { ...set.stage.stage.imageFormats, [first]: 'png' },
        },
      },
    } as BulkSet;
    const rebound = { ...plan, inputs: { ...plan.inputs } } as BulkImportPlan;
    expect(await code(() => uploadBulk(store, wrong, rebound, { yes: true, outDir: out }))).toMatch(
      /plan_stage_mismatch|stage_image_format_mismatch/,
    );
  });
});
