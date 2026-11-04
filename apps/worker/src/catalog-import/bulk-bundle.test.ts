import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bulkAnchorListBytes } from '@keyif/catalog-manifest/bulk-import';
import { sha256 } from '@keyif/catalog-manifest';
import { FILE_CAP, INDEX_CAP, MEMBER_CAP, TOTAL_CAP, openBundle, readMember } from './bundle.js';
import { loadBulkStage, runBulkStage } from './bulk-stage.js';
import {
  BULK_INDEX_NAME,
  openBulkBundle,
  parseShardSidecar,
  readBulkMember,
  requiredBulkFiles,
  verifyBulkBundle,
} from './bulk-bundle.js';
import { bulkScenario, sha, type BulkScenario } from '../../test/support/bulk-scenario.js';
import { buildTar } from '../../test/support/tar.js';

let dir: string;
let s: BulkScenario;
let n = 0;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cv2-05f3-bundle-'));
  s = await bulkScenario({ anchors: 5, perShard: 4 });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const fresh = () => join(dir, `d${n++}`);
const code = async (work: () => Promise<unknown> | unknown) => {
  try {
    await work();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
};
const opened = async (hooks: Parameters<BulkScenario['write']>[1] = {}) => {
  const path = fresh();
  s.write(path, hooks);
  return { path, open: () => openBulkBundle(path) };
};

describe('bulk shard reader (spec 5.2, 7.2)', () => {
  it('resolves every member through the index across shards that are not aligned with anchors', async () => {
    const { open } = await opened();
    const bundle = await open();
    expect(s.shardCount).toBeGreaterThanOrEqual(3);
    expect(bundle.shards).toHaveLength(s.shardCount);
    expect([...bundle.where.keys()].sort()).toEqual(s.hashes);
    // a shard holds files of several anchors and an anchor's files live in several shards
    const shardOf = (sha256Hex: string) => bundle.where.get(sha256Hex)!;
    const anchorShards = s.verified.anchors.map(
      (a) =>
        new Set([
          shardOf(a.record.primary!.sha256),
          shardOf((a.record.mobile as { sha256: string }).sha256),
          ...a.images.map((i) => shardOf(i.sha256)),
        ]).size,
    );
    expect(Math.max(...anchorShards)).toBeGreaterThan(1);
    for (const hash of s.hashes) {
      const bytes = await readBulkMember(bundle, hash);
      expect(sha(bytes)).toBe(hash);
      expect(bytes.equals(s.files.get(hash)!)).toBe(true);
    }
    expect(await code(() => readBulkMember(bundle, sha(Buffer.from('nobody'))))).toBe(
      'bundle_file_missing',
    );
    // the shared image is in exactly one shard
    expect([...bundle.where.values()].length).toBe(s.hashes.length);
  });

  it('prints the sha256 of the raw index and keeps the per-shard caps of the seed reader', async () => {
    const written = s.write(fresh());
    const path = fresh();
    s.write(path);
    const bundle = await openBulkBundle(path);
    expect(bundle.indexSha256).toBe(sha(readFileSync(join(path, BULK_INDEX_NAME))));
    expect(bundle.indexSha256).toBe(written.indexSha256);
    expect([MEMBER_CAP, TOTAL_CAP, FILE_CAP, INDEX_CAP]).toEqual([
      20_000,
      2 * 1024 ** 3,
      64 * 1024 ** 2,
      8 * 1024 ** 2,
    ]);
  });

  it('verifies the bundle against the anchors: inputs, anchor list, exact file set', async () => {
    const { open } = await opened();
    const bundle = await open();
    const checked = verifyBulkBundle(bundle, s.verified);
    expect(checked.files).toBe(s.hashes.length);
    expect(Object.values(checked.imageFormats).every((f) => f === 'jpeg')).toBe(true);
    expect(requiredBulkFiles(s.verified).size).toBe(s.hashes.length);
  });

  it('refuses a bundle for other inputs, another anchor list, missing or extra files', async () => {
    const { open } = await opened();
    const bundle = await open();
    const hashes = (over: object) =>
      ({ ...s.verified.hashes, ...over }) as typeof s.verified.hashes;
    expect(
      await code(() =>
        verifyBulkBundle(bundle, {
          ...s.verified,
          hashes: hashes({ manifests: sha(Buffer.from('x')) }),
        }),
      ),
    ).toBe('bundle_inputs_mismatch');
    expect(
      await code(() =>
        verifyBulkBundle(bundle, {
          ...s.verified,
          hashes: hashes({ report: sha(Buffer.from('x')) }),
        }),
      ),
    ).toBe('bundle_inputs_mismatch');
    // one anchor fewer: the index names another anchor list
    const fewer = { ...s.verified, anchors: s.verified.anchors.slice(1) };
    expect(await code(() => verifyBulkBundle(bundle, fewer))).toBe('bundle_anchor_set_mismatch');
    // an index that agrees with that shorter list still holds the first anchor's files: extra
    const subset = await opened({
      index: (index) => {
        (index.inputs as Record<string, string>).anchorsSha256 = sha(
          Buffer.from(bulkAnchorListBytes(fewer)),
        );
        index.anchors = fewer.anchors.length;
      },
    });
    expect(await code(async () => verifyBulkBundle(await subset.open(), fewer))).toBe(
      'bundle_file_extra',
    );
    // an anchor with a file the bundle does not hold
    const stranger = structuredClone(s.verified.anchors[0]!);
    stranger.record.primary!.sha256 = sha(Buffer.from('not exported'));
    const missing = { ...s.verified, anchors: [stranger, ...s.verified.anchors.slice(1)] };
    const withMissing = await opened({
      index: (index) => {
        (index.inputs as Record<string, string>).anchorsSha256 = sha(
          Buffer.from(bulkAnchorListBytes(missing)),
        );
      },
    });
    expect(await code(async () => verifyBulkBundle(await withMissing.open(), missing))).toBe(
      'bundle_file_missing',
    );
    // a size the index does not agree with
    const resized = structuredClone(s.verified.anchors[0]!);
    resized.record.primary!.bytes += 1;
    expect(
      await code(() =>
        verifyBulkBundle(bundle, {
          ...s.verified,
          anchors: [resized, ...s.verified.anchors.slice(1)],
        }),
      ),
    ).toBe('bundle_index_mismatch');
  });

  it('refuses a missing, malformed or lying index', async () => {
    const missing = await opened();
    unlinkSync(join(missing.path, BULK_INDEX_NAME));
    expect(await code(missing.open)).toBe('bundle_index_missing');
    const extraKey = await opened({ index: (index) => (index.extra = 1) });
    expect(await code(extraKey.open)).toBe('bundle_index_invalid');
    const duplicateKey = await opened();
    writeFileSync(join(duplicateKey.path, BULK_INDEX_NAME), '{"schema":"a","schema":"b"}');
    expect(await code(duplicateKey.open)).toBe('bundle_index_invalid');
    const names = await opened({
      index: (index) => {
        (index.shards as { name: string }[])[0]!.name = 'bulk-export-001.tar';
      },
    });
    expect(await code(names.open)).toBe('bundle_shard_names');
    const foreign = await opened({
      index: (index) => {
        (index.files as Record<string, { shard: number }>)[s.hashes[0]!]!.shard = 2;
      },
    });
    expect(await code(foreign.open)).toBe('bundle_shard_index_mismatch');
    const offset = await opened({
      index: (index) => {
        (index.files as Record<string, { offset: number }>)[s.hashes[1]!]!.offset += 512;
      },
    });
    expect(await code(offset.open)).toBe('bundle_shard_offset_mismatch');
    const unlisted = await opened({
      index: (index) => {
        delete (index.files as Record<string, unknown>)[s.hashes[2]!];
      },
    });
    expect(await code(unlisted.open)).toBe('bundle_shard_index_mismatch');
    const ghost = await opened({
      index: (index) => {
        (index.files as Record<string, unknown>)[sha(Buffer.from('ghost'))] = {
          ...(index.files as Record<string, object>)[s.hashes[0]!],
          shard: 0,
          offset: 512,
        };
      },
    });
    expect(await code(ghost.open)).toBe('bundle_shard_file_missing');
    const sizes = await opened({
      index: (index) => {
        (index.files as Record<string, { bytes: number }>)[s.hashes[3]!]!.bytes += 1;
      },
    });
    expect(await code(sizes.open)).toBe('bundle_shard_index_mismatch');
  });

  it('refuses extra or missing files in the directory, a bad sidecar and a changed shard', async () => {
    const extra = await opened();
    writeFileSync(join(extra.path, 'bulk-export-099.tar'), 'x');
    expect(await code(extra.open)).toBe('bundle_shard_extra');
    const partial = await opened();
    writeFileSync(join(partial.path, '.bulk-export-000.tar.partial'), 'x');
    expect(await code(partial.open)).toBe('bundle_shard_extra');
    const lost = await opened();
    unlinkSync(join(lost.path, 'bulk-export-001.tar'));
    expect(await code(lost.open)).toBe('bundle_shard_missing');
    const noSidecar = await opened();
    unlinkSync(join(noSidecar.path, 'bulk-export-001.tar.sha256'));
    expect(await code(noSidecar.open)).toBe('bundle_shard_missing');
    const wrong = await opened({
      sidecar: (number, text) =>
        number === 1 ? text.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')) : text,
    });
    expect(await code(wrong.open)).toBe('bundle_shard_sidecar_mismatch');
    const named = await opened({
      sidecar: (number, text) => (number === 0 ? text.replace('000', '001') : text),
    });
    expect(await code(named.open)).toBe('bundle_shard_sidecar_invalid');
    // a valid but different tar (one more zero block) whose sidecar and index still name the original bytes: the scanned hash disagrees
    const original = s.originalTars();
    const oldSidecar = (number: number, text: string) =>
      number === 1 ? `${sha(original[1]!)}  bulk-export-001.tar\n` : text;
    const grown = await opened({
      tars: (tars) => (tars[1] = Buffer.concat([tars[1]!, Buffer.alloc(512)])),
      index: (index) => {
        (index.shards as { tarSha256: string }[])[1]!.tarSha256 = sha(original[1]!);
      },
      sidecar: oldSidecar,
    });
    expect(await code(grown.open)).toBe('bundle_shard_sha_mismatch');
    // a sidecar that names other bytes than the index does
    const stale = await opened({
      tars: (tars) => (tars[1] = Buffer.concat([tars[1]!, Buffer.alloc(512)])),
      sidecar: oldSidecar,
    });
    expect(await code(stale.open)).toBe('bundle_shard_sidecar_mismatch');
    // the strict scan of the seed reader is unchanged: a flipped data byte is a hash mismatch
    const flipped = await opened({
      tars: (tars) => {
        const copy = Buffer.from(tars[0]!);
        copy[600]! ^= 1;
        tars[0] = copy;
      },
    });
    expect(await code(flipped.open)).toBe('bundle_hash_mismatch');
  });

  it('refuses a sha that lives in two shards and a seed bundle posing as a shard', async () => {
    const dup = await opened({
      index: (index) => {
        (index.shards as { members: number }[])[1]!.members += 1;
      },
      tars: (tars) => {
        // shard 1 additionally carries the first file of shard 0 and says so in its own index
        const first = s.hashes[0]!;
        const members = s.shardMembers[1]!;
        const all = [...members, first].sort();
        tars[1] = buildTar([
          ...all.map((h) => ({ name: `files/${h}`, data: s.files.get(h)! })),
          {
            name: 'index.json',
            data: Buffer.from(
              `${JSON.stringify({
                schema: 'keyif.cv2-05f3-shard/1',
                files: Object.fromEntries(all.map((h) => [h, s.index.get(h)!])),
              })}\n`,
            ),
          },
        ]);
      },
    });
    expect(await code(dup.open)).toBe('bundle_shard_duplicate');
    // a shard whose index.json is a seed-export index is refused by schema
    const seedLike = await opened({
      tars: (tars) => {
        const members = s.shardMembers[0]!;
        tars[0] = buildTar([
          ...members.map((h) => ({ name: `files/${h}`, data: s.files.get(h)! })),
          {
            name: 'index.json',
            data: Buffer.from(
              `${JSON.stringify({
                schema: 'keyif.cv2-05b-export/1',
                files: Object.fromEntries(members.map((h) => [h, s.index.get(h)!])),
              })}\n`,
            ),
          },
        ]);
      },
    });
    expect(await code(seedLike.open)).toBe('bundle_index_invalid');
  });

  it('refuses a member count the index does not agree with (bundle_shard_members_mismatch)', async () => {
    const lying = await opened({
      index: (index) => {
        (index.shards as { members: number }[])[0]!.members += 1;
      },
    });
    expect(await code(lying.open)).toBe('bundle_shard_members_mismatch');
  });

  it('a shard is not a seed bundle: openBundle refuses its index schema', async () => {
    const { path } = await opened();
    expect(await code(() => openBundle(join(path, 'bulk-export-000.tar')))).toBe(
      'bundle_index_invalid',
    );
  });

  it('parses the per-shard sidecar strictly', () => {
    const h = sha256('x');
    expect(parseShardSidecar('bulk-export-007.tar', `${h}  bulk-export-007.tar\n`)).toBe(h);
    for (const bad of [
      `${h} bulk-export-007.tar\n`,
      `${h}  bulk-export-008.tar\n`,
      `${h}  seed-export.tar\n`,
      `${h.toUpperCase()}  bulk-export-007.tar\n`,
      '',
    ])
      expect(() => parseShardSidecar('bulk-export-007.tar', bad), bad).toThrow(
        'bundle_shard_sidecar_invalid',
      );
  });

  it('readMember still re-hashes a member of an opened shard', async () => {
    const { open, path } = await opened();
    const bundle = await open();
    const hash = s.hashes[0]!;
    const shard = bundle.shards[bundle.where.get(hash)!]!;
    const tarPath = join(
      path,
      `bulk-export-${String(bundle.where.get(hash)!).padStart(3, '0')}.tar`,
    );
    const bytes = readFileSync(tarPath);
    bytes[shard.members.get(`files/${hash}`)!.offset]! ^= 1;
    writeFileSync(tarPath, bytes);
    expect(await code(() => readMember(shard, hash))).toBe('bundle_hash_mismatch');
    expect(readdirSync(path).length).toBeGreaterThan(s.shardCount);
  });
});

describe('compatibility with tools/catalog-cv2/export-cv2-05f3.py (the real writer)', () => {
  it('reads the shards the Python export tool writes, verifies them and stages them', async () => {
    const home = mkdtempSync(join(realpathSync(tmpdir()), 'cv2-05f3-export-'));
    try {
      const roots: Record<string, string> = {};
      for (const alias of ['catalog', 'abo', 'fixtures', 'sam']) {
        roots[alias] = join(home, alias);
        mkdirSync(roots[alias], { recursive: true });
      }
      // The assets of the scenario written where the tool expects them, and manifests that cite them by `a09/<alias>/<path>`.
      const place = (alias: string, rel: string, sha256Hex: string) => {
        const target = join(roots[alias]!, ...rel.split('/'));
        mkdirSync(join(target, '..'), { recursive: true });
        writeFileSync(target, s.files.get(sha256Hex)!);
        return `a09/${alias}/${rel}`;
      };
      const records = s.verified.anchors.map((a) => {
        const id = a.record.modelId;
        const ref = (alias: string, rel: string, facts: { sha256: string; bytes: number }) => ({
          path: place(alias, rel, facts.sha256),
          sha256: facts.sha256,
          bytes: facts.bytes,
        });
        return {
          source: 'abo',
          modelId: id,
          primary: ref('catalog', `${id}/primary.glb`, a.record.primary!),
          mobile: ref('catalog', `${id}/mobile.glb`, a.record.mobile as never),
          images: a.images.map((image, k) => ({
            ...ref('abo', `img/${id}-${k}.jpg`, image),
            role: image.role,
          })),
        };
      });
      const run = join(home, 'run');
      mkdirSync(join(run, 'dry-run'), { recursive: true });
      const manifests = Buffer.from(JSON.stringify([{ records }]));
      const report = Buffer.from(
        JSON.stringify({
          gate: {
            seedAdmissible: true,
            records: s.verified.anchors.map((a) => ({
              id: `abo:${a.record.modelId}`,
              admitted: true,
            })),
          },
          adapter: { bulk: { policySha256: sha(Buffer.from('policy')) } },
        }),
      );
      const anchors = Buffer.from(bulkAnchorListBytes(s.verified));
      writeFileSync(join(run, 'dry-run', 'manifests.json'), manifests);
      writeFileSync(join(run, 'dry-run', 'report.json'), report);
      writeFileSync(join(run, 'anchors.json'), anchors);
      const out = join(home, 'export');
      const tool = new URL('../../../../tools/catalog-cv2/export-cv2-05f3.py', import.meta.url)
        .pathname;
      const python = `
import importlib.util, json, pathlib
spec = importlib.util.spec_from_file_location('exp', ${JSON.stringify(tool)})
mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
roots = {k: pathlib.Path(v) for k, v in ${JSON.stringify(roots)}.items()}
print(json.dumps(mod.export(${JSON.stringify(run)}, ${JSON.stringify(sha(manifests))}, ${JSON.stringify(sha(report))}, ${JSON.stringify(sha(anchors))}, ${JSON.stringify(out)}, roots, max_shard_members=6)))
`;
      const result = spawnSync('python3', ['-I', '-B', '-c', python], { encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
      const summary = JSON.parse(result.stdout.trim());
      expect(summary).toMatchObject({ anchors: s.verified.anchors.length, files: s.hashes.length });
      expect(summary.shards).toBeGreaterThanOrEqual(3);

      const bundle = await openBulkBundle(out);
      expect(bundle.indexSha256).toBe(summary.index_sha256);
      expect(bundle.shards).toHaveLength(summary.shards);
      // the files of the tool are the files of the scenario, byte for byte
      expect([...bundle.where.keys()].sort()).toEqual(s.hashes);
      for (const hash of s.hashes)
        expect((await readBulkMember(bundle, hash)).equals(s.files.get(hash)!)).toBe(true);
      // the importer's side of the same facts: hashes of the files the tool read
      const verified = {
        ...s.verified,
        hashes: { ...s.verified.hashes, manifests: sha(manifests), report: sha(report) },
      };
      const checked = verifyBulkBundle(bundle, verified);
      expect(checked.files).toBe(s.hashes.length);
      expect(Object.values(checked.imageFormats).every((f) => f === 'jpeg')).toBe(true);
      // and the stage runs on it, across the tool's shards
      const stageDir = join(home, 'stage');
      const bound = await runBulkStage({ bundle, verified, outDir: stageDir });
      expect(bound.exportIndexSha256).toBe(summary.index_sha256);
      expect((await loadBulkStage(stageDir, verified, bundle.indexSha256)).sha256).toBe(
        bound.sha256,
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
