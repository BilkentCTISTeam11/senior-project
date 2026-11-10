import { describe, expect, it } from 'vitest';
import { AXIS_MAPPING, sha256, type CategoryRoles } from '@keyif/catalog-manifest';
import {
  convertAbo as convertAboWith,
  convertSam as convertSamWith,
  descriptorJsonl,
} from './descriptors.js';
import { Descriptor } from './descriptor.js';
import { parseHandoff } from './descriptor-provenance.js';

/** Synthetic copy of the handoff "Conventions verified" section shape. */
const handoffText = [
  '# Handoff',
  '',
  '## Conventions verified',
  '',
  '- ABO GLBs: metres, glTF Y-up, front +Z, floor items bottom-centre at origin; wall items',
  '  centred on the back face.',
  '- Fixtures and SAM 3D: metres, front +Z (glTF), floor items bottom-centre, wall items back face',
  '  at 0 and bottom at 0.',
  '',
  '## Next',
].join('\n');
const handoff = parseHandoff(Buffer.from(handoffText));
const convertAbo = (...args: [Uint8Array, Uint8Array, (path: string) => boolean]) =>
  convertAboWith(...args, handoff);
const convertSam = (...args: [Uint8Array, Uint8Array, unknown, Uint8Array, CategoryRoles]) =>
  convertSamWith(...args, handoff);

const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const lines = (...rows: unknown[]) =>
  Buffer.from(rows.map((row) => JSON.stringify(row)).join('\n'));
const sam = {
  name: 'washer',
  triangles: 1234,
  dims_m: [0.6, 0.58, 0.85],
  target_m: [0.7, 0.65, 0.9],
  deviation: { width: 0, depth: 0 },
  mount: 'floor',
  glb_kb: 50,
  slug: 'camasir-makinesi',
  source: 'fal-ai/sam-3/3d-objects',
};
const sources = [
  {
    name: 'washer',
    category: 'camasir-makinesi',
    mount: 'floor',
    source: 'sam3d',
    status: 'ok',
    photo: 'https://example.test/source.jpg',
    licence: 'CC-BY-2.0',
    author: 'Photographer',
    generator: 'fal-ai/sam-3/3d-objects (Meta SAM License, fal commercial use)',
  },
];
const roles: CategoryRoles = {
  'camasir-makinesi': { role: 'object', mounts: ['floor'], defaultMount: 'floor', originRules: {} },
};
const nominal = json({
  schemaVersion: 1,
  kind: 'approved_nominal',
  provenance: 'owner-approved fixture',
  records: [
    {
      source: 'renoda-sam3d',
      modelId: 'washer',
      values: { width: 0.6, depth: 0.58, height: 0.85 },
    },
  ],
});

describe('processed ABO descriptor conversion', () => {
  const mapped = json([
    { id: 'abo-one', item_id: 'upstream', slug: 'sandalye', name: 'Source', ext: [1, 2, 3] },
  ]);
  const abo = {
    id: 'abo-one',
    status: 'ok',
    trianglesBefore: 30000,
    texturePxBefore: 2048,
    bytesBefore: 1000,
    bounds: { min: [-0.5, 0, -1.5], max: [0.5, 2, 1.5] },
    reduced: false,
    bytesPrimary: 1000,
    bytesMobile: 500,
    images: [
      { file: 'abo-one-1.jpg', sourceId: 'abc' },
      { file: 'abo-one-2.jpg', sourceId: 'def' },
    ],
  };

  it('maps every listed image, keeps distinct model roles and derives scale only from mapped XYZ extents', () => {
    const [row] = convertAbo(lines(abo), mapped, () => true);
    expect(row!.metadata).toMatchObject({
      dimensions: { width: 1, depth: 3, height: 2 },
      axisMapping: AXIS_MAPPING,
      scaleBasis: {
        kind: 'source_model_extent',
        values: { width: 1, depth: 3, height: 2 },
        evidenceSha256: sha256(mapped),
      },
    });
    expect(row!.primary.path).toBe('abo/glb/abo-one.glb');
    expect(row!.mobile.path).toBe('abo/mobile/abo-one.glb');
    expect(row!.images.map((image) => image.path)).toEqual([
      'abo/img/abo-one-1.jpg',
      'abo/img/abo-one-2.jpg',
    ]);
    for (const image of row!.images)
      expect(image).toMatchObject({
        role: 'catalogue_photo',
        licence: {
          id: 'CC-BY-4.0',
          author: 'Amazon.com',
          attribution: 'Amazon.com — Amazon Berkeley Objects, CC BY 4.0, düzenlendi',
        },
      });
    expect(row!.metadata.modelProvenance).toEqual({
      licence: {
        id: 'CC-BY-4.0',
        termsUrl: 'https://creativecommons.org/licenses/by/4.0/',
        attribution: 'Amazon.com — Amazon Berkeley Objects, CC BY 4.0, düzenlendi',
        changes: 'optimised; mobile derivative',
        author: 'Amazon.com',
        sourceUrl: 'https://amazon-berkeley-objects.s3.amazonaws.com/index.html',
      },
      appearance: {
        value: `CV2-03 handoff, Conventions verified: ${handoff.abo}`,
        artifactSha256: handoff.sha256,
      },
    });
    const front = { value: '+Z', artifactSha256: handoff.sha256 };
    expect(row!.primary.front).toEqual(front);
    expect(row!.mobile).toEqual({ path: 'abo/mobile/abo-one.glb', front });
  });

  it('retains a failed record with a missing mobile role and never substitutes the primary', () => {
    const [row] = convertAbo(
      lines({
        ...abo,
        status: 'error',
        error: 'Could not simplify asset to 25000 triangles without losing topology',
      }),
      mapped,
      () => false,
    );
    expect(row!.status).toBe('budget_failed');
    expect(row!.mobile.path).toBe('abo/missing-mobile/abo-one.glb');
    expect(row!.mobile.path).not.toBe(row!.primary.path);
    expect(descriptorJsonl([row!])).not.toContain('Could not simplify');
  });

  it('never lets an ABO descriptor defer its mobile role to the worker', () => {
    const [row] = convertAbo(lines(abo), mapped, () => true);
    expect(Descriptor.safeParse({ ...row, mobile: { derivation: 'worker' } }).success).toBe(false);
    expect(
      Descriptor.safeParse({ ...row, source: 'renoda-sam3d', mobile: { derivation: 'worker' } })
        .success,
    ).toBe(true);
  });

  it('rejects an unsafe image filename and an unknown model identity', () => {
    expect(() =>
      convertAbo(lines({ ...abo, images: [{ file: '../private.jpg' }] }), mapped, () => true),
    ).toThrow();
    expect(() => convertAbo(lines({ ...abo, id: 'unknown' }), mapped, () => true)).toThrow(
      'unknown_mapped_identity',
    );
  });
});

describe('processed SAM descriptor conversion', () => {
  it.each([
    ['licence', 'CC-BY-SA-4.0', 'unknown_sam_licence'],
    ['generator', 'fal-ai/other-model', 'unknown_sam_generator'],
    ['generator', 'fal-ai/sam-3/3d-objects-v2', 'unknown_sam_generator'],
  ])('rejects SAM %s %s', (field, value, code) => {
    expect(() =>
      convertSam(lines(sam), lines(), [{ ...sources[0], [field]: value }], nominal, roles),
    ).toThrow(code);
  });
  it('keeps the source note in the model licence changes', () => {
    const [row] = convertSam(
      lines(sam),
      lines(),
      [{ ...sources[0], note: 'logos painted out' }],
      nominal,
      roles,
    );
    expect(row!.metadata.modelProvenance!.licence.changes).toBe(
      'logos painted out; 3D model generated with fal-ai/sam-3/3d-objects',
    );
  });
  it.each(['author', 'licence', 'note', 'generator'])(
    'rejects private absolute paths in copied SAM %s',
    (field) => {
      expect(() =>
        convertSam(
          lines(sam),
          lines(),
          [{ ...sources[0], [field]: '/private/source' }],
          nominal,
          roles,
        ),
      ).toThrow('unsafe_source_metadata');
    },
  );
  it('uses fix-over-base dimensions but independent approved scale, preserving the raw target as source metadata', () => {
    const [row] = convertSam(
      lines(sam),
      lines({ ...sam, dims_m: [0.61, 0.59, 0.86] }),
      sources,
      nominal,
      roles,
    );
    expect(row).toMatchObject({
      status: 'ok',
      metadata: {
        dimensions: { width: 0.61, depth: 0.59, height: 0.86 },
        scaleBasis: {
          kind: 'approved_nominal',
          values: { width: 0.6, depth: 0.58, height: 0.85 },
          evidenceSha256: sha256(nominal),
        },
        sourceMetadata: { targetM: sam.target_m },
      },
    });
    expect(row!.primary.path).toBe('sam3d/out/washer.glb');
    expect(row!.mobile).toEqual({ derivation: 'worker' });
    expect(row!.images).toEqual([
      {
        path: 'sam3d/out/washer-studio.png',
        role: 'studio_render',
        licence: expect.objectContaining({ id: 'CC0-1.0', author: 'Renoda' }),
      },
    ]);
    expect(row!.metadata.modelProvenance).toEqual({
      licence: {
        id: 'CC-BY-2.0',
        termsUrl: 'https://creativecommons.org/licenses/by/2.0/',
        attribution: 'Photographer — CC-BY-2.0',
        changes: '3D model generated with fal-ai/sam-3/3d-objects',
        author: 'Photographer',
        sourceUrl: sources[0]!.photo,
      },
      appearance: {
        value: `CV2-03 handoff, Conventions verified: ${handoff.renoda}`,
        artifactSha256: sha256(Buffer.from(handoffText)),
      },
      generator: {
        name: sources[0]!.generator,
        endpoint: 'fal-ai/sam-3/3d-objects',
        termsUrl: 'https://fal.ai/models/fal-ai/sam-3/3d-objects',
      },
    });
    expect(row!.primary.front).toEqual({ value: '+Z', artifactSha256: handoff.sha256 });
    expect(row!.metadata.sourcePhotos).toEqual([
      { sourceUrl: sources[0]!.photo, licenceId: 'CC-BY-2.0', author: 'Photographer' },
    ]);
  });

  it.each(['ok', 'review', 'failed'])('maps SAM source status %s explicitly', (status) => {
    const [row] = convertSam(lines(sam), lines(), [{ ...sources[0], status }], nominal, roles);
    expect(row!.status).toBe(status === 'failed' ? 'unknown' : status);
  });

  it('keeps unknown source and missing nominal evidence incomplete, without inventing a scale basis', () => {
    const [row] = convertSam(
      lines(sam),
      lines(),
      [],
      json({ schemaVersion: 1, kind: 'approved_nominal', records: [] }),
      roles,
    );
    expect(row!.status).toBe('unknown');
    expect(row!.metadata.scaleBasis).toBeUndefined();
    expect(row!.metadata.sourcePhotos).toBeUndefined();
    expect(row!.metadata.modelProvenance).toBeUndefined();
    expect(row!.primary.front).toBeUndefined();
  });

  it('applies the existing category default override rule without changing the raw mount', () => {
    const [row] = convertSam(lines({ ...sam, mount: 'wall' }), lines(), sources, nominal, roles);
    expect(row!.metadata.mount).toBe('floor');
    expect(row!.metadata.sourceMetadata!.mount).toBe('wall');
  });

  it('rejects conflicting fix duplicates and produces deterministic JSONL for reordered inputs', () => {
    expect(() =>
      convertSam(lines(sam), lines(sam, { ...sam, glb_kb: 100 }), sources, nominal, roles),
    ).toThrow('conflicting_manifest_duplicate');
    const one = convertSam(lines(sam, { ...sam, name: 'a' }), lines(), sources, nominal, roles);
    const two = convertSam(lines({ ...sam, name: 'a' }, sam), lines(), sources, nominal, roles);
    expect(descriptorJsonl(one)).toBe(descriptorJsonl(two));
    expect(
      descriptorJsonl(one)
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).modelId),
    ).toEqual(['a', 'washer']);
  });
});
