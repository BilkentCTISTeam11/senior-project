import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sha256 } from '@keyif/catalog-manifest';
import type { VerifiedAttachInputs } from '@keyif/catalog-manifest/family-attach';
import type { Bundle } from './bundle.js';
import {
  loadAttachSet,
  loadAttachStage,
  requiredSiblingFiles,
  siblingModelKeys,
  verifySiblingBundle,
} from './attach-inputs.js';

const sha = (s: string) => sha256(s);
const file = (label: string, bytes: number) => ({ sha256: sha(label), bytes });
const record = (id: string) => ({
  primary: file(`${id}:primary`, 100),
  mobile: file(`${id}:mobile`, 50),
  images: [file(`${id}:image`, 10)],
});
/** A verified-inputs stand-in with exactly the fields the loaders read: one family of an anchor and two siblings, one single-model family. */
const verified = {
  hashes: { manifests: sha('m'), registry: sha('r'), report: sha('p'), defaults: sha('d') },
  families: [
    {
      productKey: 'abo:family:1',
      anchor: 'abo:model:A',
      members: ['abo:model:A', 'abo:model:B', 'abo:model:C'],
      wave: 'new',
    },
    { productKey: 'abo:family:2', anchor: 'abo:model:Z', members: ['abo:model:Z'], wave: 'new' },
  ],
  records: new Map(
    ['A', 'B', 'C', 'Z'].map((id) => [
      `abo:model:${id}`,
      { record: record(id), scaleEvidence: 'x' },
    ]),
  ),
} as unknown as VerifiedAttachInputs;

const bundleOf = (
  entries: Array<[string, number, 'glb' | 'image']>,
  extra: string[] = [],
): Bundle => ({
  path: '/x',
  tarSha256: sha('tar'),
  members: new Map([
    ['index.json', { name: 'index.json', size: 1, offset: 0, sha256: '0' }],
    ...[...entries.map(([h]) => h), ...extra].map(
      (h) =>
        [
          `files/${h}`,
          {
            name: `files/${h}`,
            size: entries.find((e) => e[0] === h)?.[1] ?? 1,
            offset: 0,
            sha256: h,
          },
        ] as const,
    ),
  ]),
  index: {
    schema: 'keyif.cv2-05b-export/1',
    files: Object.fromEntries(
      entries.map(([h, bytes, kind]) => [
        h,
        { bytes, kind, format: kind === 'glb' ? 'glb' : 'jpeg', refs: [] },
      ]),
    ),
  },
});
const siblingFiles = (): Array<[string, number, 'glb' | 'image']> =>
  ['B', 'C'].flatMap((id) => [
    [sha(`${id}:primary`), 100, 'glb'] as [string, number, 'glb'],
    [sha(`${id}:mobile`), 50, 'glb'] as [string, number, 'glb'],
    [sha(`${id}:image`), 10, 'image'] as [string, number, 'image'],
  ]);

describe('sibling bundle', () => {
  it('requires exactly the files of the non-anchor models of multi-member families', () => {
    const required = requiredSiblingFiles(verified);
    expect([...required.keys()].sort()).toEqual(
      siblingFiles()
        .map(([h]) => h)
        .sort(),
    );
    expect(required.get(sha('B:image'))).toEqual({ bytes: 10, kind: 'image' });
  });
  it('accepts the exact set and reports the image formats and totals', () => {
    const result = verifySiblingBundle(bundleOf(siblingFiles()), verified);
    expect(result).toEqual({
      imageFormats: { [sha('B:image')]: 'jpeg', [sha('C:image')]: 'jpeg' },
      files: 6,
      bytes: 2 * 160,
    });
  });
  it.each([
    ['a missing file', () => bundleOf(siblingFiles().slice(1)), 'bundle_file_missing'],
    ['an extra file', () => bundleOf(siblingFiles(), [sha('anchor-image')]), 'bundle_file_extra'],
    [
      'a wrong size',
      () =>
        bundleOf(
          siblingFiles().map(
            ([h, b, k], i) => [h, i === 0 ? b + 1 : b, k] as [string, number, 'glb' | 'image'],
          ),
        ),
      'bundle_hash_mismatch',
    ],
    [
      'an index of another kind',
      () =>
        bundleOf(
          siblingFiles().map(
            ([h, b, k], i) => [h, b, i === 2 ? 'glb' : k] as [string, number, 'glb' | 'image'],
          ),
        ),
      'bundle_index_mismatch',
    ],
  ])('refuses %s', (_name, make, code) => {
    expect(() => verifySiblingBundle(make(), verified)).toThrow(code);
  });
  it('lists the sibling models a stage record must exist for, sorted', () => {
    expect(siblingModelKeys(verified)).toEqual(['abo:model:B', 'abo:model:C']);
  });
});

describe('loadAttachStage', () => {
  const stageOf = (over: Record<string, unknown> = {}) => ({
    schemaVersion: 1,
    inputs: {
      manifestsSha256: verified.hashes.manifests,
      registrySha256: verified.hashes.registry,
      reportSha256: verified.hashes.report,
      defaultsSha256: verified.hashes.defaults,
      bundleSha256: sha('tar'),
    },
    records: Object.fromEntries(
      ['B', 'C'].map((id) => [
        `abo:model:${id}`,
        { heightMap: { n: 1, min: [0], max: [0.5] }, mobile: file(`${id}:mobile`, 50) },
      ]),
    ),
    derived: {},
    imageFormats: {},
    ...over,
  });
  const withDir = async (
    stage: unknown,
    derived: Array<[string, Buffer]> = [],
    work: (dir: string) => Promise<void>,
  ) => {
    const dir = mkdtempSync(join(tmpdir(), 'attach-stage-'));
    try {
      mkdirSync(join(dir, 'derived'));
      writeFileSync(join(dir, 'stage.json'), JSON.stringify(stage));
      for (const [h, b] of derived) writeFileSync(join(dir, 'derived', `${h}.glb`), b);
      await work(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('accepts a stage that belongs to the inputs and the bundle and covers every sibling', async () => {
    await withDir(stageOf(), [], async (dir) => {
      expect(Object.keys((await loadAttachStage(dir, verified, sha('tar'))).records)).toEqual([
        'abo:model:B',
        'abo:model:C',
      ]);
      // the bundle binding is only checked when a bundle is open
      expect(await loadAttachStage(dir, verified, null)).toBeDefined();
    });
  });
  it('refuses a stage of other inputs, of another bundle, with a missing or extra record, or with a damaged derived file', async () => {
    await withDir(
      stageOf({ inputs: { ...stageOf().inputs, manifestsSha256: sha('other') } }),
      [],
      async (dir) => {
        await expect(loadAttachStage(dir, verified, null)).rejects.toThrow('stage_inputs_mismatch');
      },
    );
    await withDir(stageOf(), [], async (dir) => {
      await expect(loadAttachStage(dir, verified, sha('another tar'))).rejects.toThrow(
        'stage_bundle_mismatch',
      );
    });
    const one = stageOf();
    delete (one.records as Record<string, unknown>)['abo:model:C'];
    await withDir(one, [], async (dir) => {
      await expect(loadAttachStage(dir, verified, null)).rejects.toThrow('stage_records_mismatch');
    });
    await withDir(
      stageOf({
        records: { ...stageOf().records, 'abo:model:A': stageOf().records['abo:model:B' as never] },
      }),
      [],
      async (dir) => {
        await expect(loadAttachStage(dir, verified, null)).rejects.toThrow(
          'stage_records_mismatch',
        );
      },
    );
    const derivedFacts = {
      sha256: sha('d'),
      bytes: 3,
      triangles: 1,
      maxTexturePx: 1,
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    };
    await withDir(
      stageOf({ derived: { 'abo:model:B': derivedFacts } }),
      [['x'.repeat(64) as string, Buffer.from('abc')]],
      async (dir) => {
        await expect(loadAttachStage(dir, verified, null)).rejects.toThrow(
          'stage_derived_mismatch',
        );
      },
    );
    await withDir(
      stageOf({ derived: { 'abo:model:B': derivedFacts } }),
      [[sha('d'), Buffer.from('abd')]],
      async (dir) => {
        await expect(loadAttachStage(dir, verified, null)).rejects.toThrow(
          'stage_derived_mismatch',
        );
      },
    );
    const empty = mkdtempSync(join(tmpdir(), 'attach-stage-'));
    await expect(loadAttachStage(empty, verified, null)).rejects.toThrow('stage_missing');
    rmSync(empty, { recursive: true, force: true });
  });
});

describe('loadAttachSet', () => {
  it('fails closed with bulk_pins_unset while the reviewed pins are empty, after reading the files but before trusting any', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attach-set-'));
    try {
      mkdirSync(join(dir, 'in'));
      for (const f of [
        'manifests',
        'registry',
        'report',
        'sibling_of_seeded',
        'selection-r4-bulk',
        'selection-r4-families',
        'variant-labels-r1',
      ])
        writeFileSync(join(dir, 'in', `${f}.json`), '{}');
      await expect(loadAttachSet(dir, {}, { needBytes: false })).rejects.toThrow('bulk_pins_unset');
      await expect(loadAttachSet(join(dir, 'missing'), {}, { needBytes: false })).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
