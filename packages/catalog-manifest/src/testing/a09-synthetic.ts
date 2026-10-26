/**
 * Test-only synthetic A-09 bundle (CV2-05a5 C10). Never exported from the package entry and never
 * derived from A's real manifest: every identity, digest and size here is invented.
 */
import { readFileSync } from 'node:fs';
import {
  A09_MEASURED_BASIS_NOTE,
  A09_SCHEMA,
  a09InspectorPath,
  a09RefKey,
  type A09Aliases,
  type A09FinalBundle,
  type A09FinalFile,
  type A09Record,
  type A09Ref,
  type A09Root,
} from '../a09-final';
import type { A09AdapterContext } from '../a09-adapter';
import { createAboRegistry, sha256, stableJson } from '../identity';
import type { AssetFacts, CategoryRoles, Selection } from '../schema';

export const ALIASES: A09Aliases = Object.freeze({
  catalog: 'a09/catalog',
  abo: 'a09/abo',
  fixtures: 'a09/fixtures',
  sam: 'a09/sam',
});
export const ROLES: CategoryRoles = JSON.parse(
  readFileSync(new URL('../../data/category-roles.json', import.meta.url), 'utf8'),
);
export const LEAVES = Object.keys(ROLES);
const LICENCE = {
  abo: {
    id: 'CC-BY-4.0',
    termsUrl: 'https://creativecommons.org/licenses/by/4.0/',
    author: 'Amazon.com',
    sourceUrl: 'https://amazon-berkeley-objects.s3.amazonaws.com/index.html',
    changes: 'origin translation; optimisation; mobile derivative; see modifications',
    attribution: 'Amazon.com — CC-BY-4.0',
  },
  render: {
    id: 'CC0-1.0',
    termsUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    author: 'Renoda',
    sourceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    changes: 'Renoda generated render',
    attribution: 'Renoda — CC0-1.0',
  },
  sam: {
    id: 'LicenseRef-Meta-SAM',
    termsUrl: 'https://github.com/facebookresearch/sam-3d-objects/blob/main/LICENSE',
    author: 'Meta Platforms, Inc.',
    sourceUrl: 'https://fal.ai/models/fal-ai/sam-3/3d-objects',
    changes: 'generated from a brand-painted input photo; origin translation',
    attribution: 'SAM 3D Objects — Meta SAM License',
  },
};

/** Deterministic synthetic bytes for any referenced file. */
export const content = (root: string, path: string) => Buffer.from(`synthetic:${root}:${path}\n`);
export function ref(root: A09Root, path: string): A09Ref {
  return { root, path, sha256: sha256(content(root, path)) };
}
type Bounds = { min: [number, number, number]; max: [number, number, number] };
function asset(root: A09Root, path: string, bounds: Bounds, triangles = 1000) {
  return {
    ...ref(root, path),
    bytes: content(root, path).length,
    triangles,
    maxTexturePx: 1024,
    bounds,
  };
}
function image(
  root: A09Root,
  path: string,
  role: A09Record['images'][number]['role'],
  licence: typeof LICENCE.abo,
) {
  return {
    ...ref(root, path),
    bytes: content(root, path).length,
    width: 1000,
    height: 1000,
    role,
    licence,
    author: licence.author,
    sourceUrl: licence.sourceUrl,
    changes: licence.changes,
  };
}
const box = (w: number, h: number, d: number): Bounds => ({
  min: [-w / 2, 0, -d / 2],
  max: [w / 2, h, d / 2],
});

export const ABO_MAPPED = [
  {
    id: 'B000000001',
    item_id: 'B000000001',
    slug: 'sehpa',
    name: 'Rivet Synthetic Side Table',
    ext: [0.5, 0.6, 0.4],
  },
  {
    id: 'B000000002',
    item_id: 'B000000002',
    slug: 'sehpa',
    name: 'Synthetic Coffee Table',
    ext: [0.9, 0.45, 0.6],
  },
];
export const ABO_FAMILIES = {
  'sehpa|synthetic side table': ['B000000001'],
  'sehpa|synthetic coffee table': ['B000000002'],
};
export const SAM_SOURCES = [
  {
    name: 'washer-front-white',
    category: 'camasir-makinesi',
    photo: 'https://example.test/washer.jpg',
    licence: 'CC-BY-2.0',
    author: 'Photo Author',
  },
  {
    name: 'washer-top-load',
    category: 'camasir-makinesi',
    photo: 'https://example.test/top.jpg',
    licence: 'CC-BY-4.0',
    author: 'Photo Author',
  },
  {
    name: 'basin-pedestal',
    category: 'lavabo-dolabi',
    photo: 'https://example.test/basin.jpg',
    licence: 'CC-BY-4.0',
    author: 'Photo Author',
  },
  {
    name: 'toaster-2-slot',
    category: 'kucuk-ev-aleti',
    photo: 'https://example.test/toaster.jpg',
    licence: 'CC-BY-4.0',
    author: 'Photo Author',
  },
  // CV2-05a7 SAM items (categories as in B's sam3d-sources.json).
  ...(
    [
      ['basin-countertop-rect', 'lavabo-dolabi'],
      ['bin-steel-50l', 'kutu-sepet'],
      ['coffee-machine-espresso', 'kucuk-ev-aleti'],
      ['coffee-maker-drip', 'kucuk-ev-aleti'],
      ['fan-tower', 'vantilator'],
      ['faucet-basin', 'batarya'],
      ['hob-ceramic-77', 'ocak'],
      ['hob-induction-portable', 'ocak'],
      ['split-ac-indoor', 'klima'],
      ['toaster-oven', 'kucuk-ev-aleti'],
      ['tv-40-stand', 'televizyon'],
      ['water-heater-instant-3l', 'termosifon'],
    ] as const
  ).map(([name, category]) => ({
    name,
    category,
    photo: `https://example.test/${name}.jpg`,
    licence: 'CC-BY-4.0',
    author: 'Photo Author',
  })),
];
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
export const INPUT_FILES: Record<string, { root: A09Root; path: string; bytes: Buffer }> = {
  abo_mapped: { root: 'catalog', path: 'a09/control-v1/abo-mapped.json', bytes: json(ABO_MAPPED) },
  abo_families: {
    root: 'catalog',
    path: 'a09/control-v1/abo-families.json',
    bytes: json(ABO_FAMILIES),
  },
  sam_sources: {
    root: 'catalog',
    path: 'a09/control-v1/sam3d-sources.json',
    bytes: json(SAM_SOURCES),
  },
  category_roles: {
    root: 'catalog',
    path: 'a09/control-v1/category-roles.json',
    bytes: json(ROLES),
  },
  // A's pinned build-inputs pack (final-v1 INPUTS `input_pack`, CV2-05a7 U6).
  input_pack: {
    root: 'catalog',
    path: 'a09/control-v1/build-inputs.json',
    bytes: json({ schema: 'keyif.a09-build-inputs/1', synthetic: true }),
  },
  fixtures_base: {
    root: 'fixtures',
    path: 'manifest.jsonl',
    bytes: Buffer.from(
      [
        { name: 'panel-radiator-600', kind: 'towel_radiator' },
        { name: 'hob-ceramic-60', kind: 'hob' },
        { name: 'hob-gas-60', kind: 'hob' },
      ]
        .map((row) => JSON.stringify(row) + '\n')
        .join(''),
    ),
  },
  fixtures_fix: { root: 'fixtures', path: 'manifest-fix.jsonl', bytes: Buffer.from('') },
  fixtures_fix2: {
    root: 'fixtures',
    path: 'manifest-fix2.jsonl',
    bytes: Buffer.from(
      JSON.stringify({ name: 'panel-radiator-600', kind: 'panel_radiator' }) + '\n',
    ),
  },
};
/** Bytes of every file a record references (for on-disk worker tests). */
export function fileBytes(root: string, path: string): Buffer {
  const input = Object.values(INPUT_FILES).find((f) => f.root === root && f.path === path);
  return input ? input.bytes : content(root, path);
}
const inputArtifacts = () =>
  Object.entries(INPUT_FILES)
    .map(([kind, f]) => ({
      root: f.root,
      path: f.path,
      sha256: sha256(f.bytes),
      bytes: f.bytes.length,
      kind,
    }))
    .sort((a, b) => (a.root + a.path < b.root + b.path ? -1 : 1));

function common(sourceId: string, root: A09Root) {
  const base = `a06/${sourceId}`;
  const a04 = ref('catalog', `a04/${sourceId}/receipt.json`);
  const front = ref('catalog', `a04/${sourceId}/front-view.json`);
  const ledger = ref('catalog', 'a07/visual-ledger.json');
  return { base, a04, front, ledger, root };
}

/** Accepted ABO record (floor table) with full evidence. */
export function aboRecord(modelId = 'B000000001'): A09Record {
  const sourceId = `abo-${modelId}`;
  const row = ABO_MAPPED.find((r) => r.id === modelId)!;
  const [w, h, d] = row.ext as [number, number, number];
  const c = common(sourceId, 'catalog');
  const primary = asset('catalog', `${c.base}/primary.glb`, box(w, h, d));
  const mobile = asset('catalog', `${c.base}/mobile.glb`, box(w, h, d), 500);
  const a06 = ref('catalog', `${c.base}/receipt.json`);
  const family = Object.entries(ABO_FAMILIES).find(([, ids]) => ids.includes(modelId))![0];
  return finishRecord({
    schema: A09_SCHEMA,
    sourceId,
    source: 'abo',
    modelId,
    upstreamItemId: modelId,
    familyKey: family.normalize('NFC'),
    status: 'accepted',
    // A's proposal differs from B's revision 2 for models outside it.
    ...(R2_IDS.includes(sourceId)
      ? { reasons: ['gates_passed'], flags: [] }
      : {
          reasons: ['gates_passed_with_flags'],
          flags: [{ code: 'selection_difference', detail: { aSelected: true, bSelected: false } }],
        }),
    selectedSeed: true,
    categorySlug: 'sehpa',
    mount: 'floor',
    role: 'object',
    originPolicy: 'editor_bbox_bottom_center',
    primary,
    mobile,
    mobileMissingReason: null,
    images: [1, 2].map((n) =>
      image('abo', `out/img/${modelId}-${n}.jpg`, 'catalogue_photo', LICENCE.abo),
    ),
    dimensions: { width: w, depth: d, height: h },
    scaleBasis: {
      kind: 'source_model_extent',
      values: { width: w, depth: d, height: h },
      evidenceSha256: sha256(INPUT_FILES.abo_mapped!.bytes),
    },
    licence: LICENCE.abo,
    modifications: [{ kind: 'a04_translation', receipt: c.a04, note: 'translate' }],
    receipts: {
      a01: ref('catalog', `a01/${sourceId}/receipt.json`),
      a03: [c.front],
      a04: c.a04,
      a06,
    },
    visual: { state: 'pass', ledger: c.ledger },
    attestations: {
      front: {
        value: '+Z',
        evidenceSha256: c.front.sha256,
        sourceSha256: sha256(`${sourceId}:pre-a04`),
        finalPrimarySha256: primary.sha256,
        lineageSha256: c.a04.sha256,
      },
      appearance: { value: 'pass', evidenceSha256: c.ledger.sha256, primarySha256: primary.sha256 },
    },
    sourceArtifacts: [],
    distinctEligibleImages: 2,
    photoCrosswalk: {
      aPaths: [`out/img/${modelId}-1.jpg`, `out/img/${modelId}-2.jpg`],
      bFiles: [`${modelId}-1.jpg`, `${modelId}-2.jpg`],
      bRehearsalFailure: false,
      bPhotos: [],
      bDistinctEligible: 0,
      samePhotoList: true,
    },
  });
}
function nominal(
  sourceId: string,
  root: A09Root,
  dims: { width: number; depth: number; height: number },
) {
  const c = common(sourceId, root);
  const a06 = ref('catalog', `${c.base}/receipt.json`);
  const primary = asset(
    'catalog',
    `${c.base}/primary.glb`,
    box(dims.width, dims.height, dims.depth),
  );
  return { c, a06, primary };
}
/** Accepted fixture: A's non-leaf slug maps through the reviewed kind table (petek, wall). */
export function fixtureRecord(
  modelId = 'panel-radiator-600',
  options: {
    categorySlug?: string;
    mount?: 'floor' | 'wall' | 'surface';
    dims?: { width: number; depth: number; height: number };
  } = {},
): A09Record {
  const sourceId = `fixture-${modelId}`;
  const dims = options.dims ?? { width: 0.68, depth: 0.132, height: 0.6 };
  const { c, a06, primary } = nominal(sourceId, 'fixtures', dims);
  return finishRecord({
    schema: A09_SCHEMA,
    sourceId,
    source: 'renoda-fixture',
    modelId,
    upstreamItemId: null,
    familyKey: null,
    status: 'accepted',
    ...(options.categorySlug
      ? { reasons: ['gates_passed'], flags: [] }
      : {
          reasons: ['gates_passed_with_flags'],
          flags: [{ code: 'category_missing_from_b', detail: 'panel_radiator' }],
        }),
    selectedSeed: true,
    categorySlug: options.categorySlug ?? 'panel_radiator',
    mount: options.mount ?? 'wall',
    role: 'object',
    originPolicy: 'editor_bbox_bottom_center',
    primary,
    mobile: asset('catalog', `${c.base}/mobile.glb`, primary.bounds, 400),
    mobileMissingReason: null,
    images: ['studio', 'room'].map((role) =>
      image(
        'fixtures',
        `out-fix2/${modelId}-${role}.png`,
        `${role}_render` as 'studio_render',
        LICENCE.render,
      ),
    ),
    dimensions: dims,
    scaleBasis: {
      kind: 'approved_nominal',
      values: dims,
      evidenceSha256: a06.sha256,
      basisNote: A09_MEASURED_BASIS_NOTE,
    },
    licence: { ...LICENCE.render, changes: 'generated; origin translation; mobile derivative' },
    modifications: [{ kind: 'a04_translation', receipt: c.a04, note: 'translate' }],
    receipts: {
      a01: ref('catalog', `a01/${sourceId}/receipt.json`),
      a03: [c.front],
      a04: c.a04,
      a06,
    },
    visual: { state: 'pass', ledger: c.ledger },
    attestations: {
      front: {
        value: '+Z',
        evidenceSha256: c.front.sha256,
        sourceSha256: sha256(`${sourceId}:pre-a04`),
        finalPrimarySha256: primary.sha256,
        lineageSha256: c.a04.sha256,
      },
      appearance: { value: 'pass', evidenceSha256: c.ledger.sha256, primarySha256: primary.sha256 },
    },
    sourceArtifacts: [],
    distinctEligibleImages: 2,
    referenceDimensions: { generatorParams: { length_mm: '600', height_mm: '600', type: '22' } },
  });
}
/** Accepted SAM record: studio + room renders, mobile deferred for MOBILE_DERIVATIVE_FAILED. */
export function samRecord(
  modelId = 'washer-front-white',
  dims = { width: 0.6, depth: 0.58, height: 0.85 },
): A09Record {
  const { c, a06, primary } = nominal(modelId, 'sam', dims);
  const source = SAM_SOURCES.find((s) => s.name === modelId)!;
  return finishRecord({
    schema: A09_SCHEMA,
    sourceId: modelId,
    source: 'renoda-sam3d',
    modelId,
    upstreamItemId: null,
    familyKey: null,
    status: 'accepted',
    reasons: ['gates_passed_with_flags'],
    flags: [
      { code: 'mobile_missing', detail: 'MOBILE_DERIVATIVE_FAILED' },
      // A proposes this replacement; B's revision-2 list does not contain it.
      ...(R2_IDS.includes(modelId)
        ? []
        : [{ code: 'selection_difference', detail: { aSelected: true, bSelected: false } }]),
    ],
    selectedSeed: true,
    categorySlug: source.category,
    mount: 'floor',
    role: 'object',
    originPolicy: 'editor_bbox_bottom_center',
    primary,
    mobile: null,
    mobileMissingReason: 'MOBILE_DERIVATIVE_FAILED',
    images: [
      image('sam', `out/${modelId}-studio.png`, 'studio_render', LICENCE.render),
      image('catalog', `a09c/${modelId}/room.png`, 'room_render', LICENCE.render),
    ],
    dimensions: dims,
    scaleBasis: {
      kind: 'approved_nominal',
      values: dims,
      evidenceSha256: a06.sha256,
      basisNote: A09_MEASURED_BASIS_NOTE,
    },
    licence: LICENCE.sam,
    modifications: [{ kind: 'a04_translation', receipt: c.a04, note: 'translate' }],
    receipts: {
      a01: ref('catalog', `a01/${modelId}/receipt.json`),
      a03: [c.front],
      a04: c.a04,
      a06,
    },
    visual: { state: 'pass', ledger: c.ledger },
    attestations: {
      front: {
        value: '+Z',
        evidenceSha256: c.front.sha256,
        sourceSha256: sha256(`${modelId}:pre-a04`),
        finalPrimarySha256: primary.sha256,
        lineageSha256: c.a04.sha256,
      },
      appearance: { value: 'pass', evidenceSha256: c.ledger.sha256, primarySha256: primary.sha256 },
    },
    sourceArtifacts: [],
    distinctEligibleImages: 2,
    referenceDimensions: { a02Target: dims },
    photoProvenance: {
      sourceUrl: source.photo,
      licence: source.licence,
      author: source.author,
      changes: 'brand logos painted out of the model input',
      paintedInputRetained: false,
    },
    generator: {
      endpoint: 'fal-ai/sam-3/3d-objects',
      metaLicenceUrl: 'https://github.com/facebookresearch/sam-3d-objects/blob/main/LICENSE',
      falTermsUrl: 'https://fal.ai/legal/terms-of-service',
    },
  });
}
/** Quarantined SAM (failed A-02 fit, never prepared): null category, no final evidence. */
export function quarantinedSam(modelId = 'basin-pedestal'): A09Record {
  return finishRecord({
    schema: A09_SCHEMA,
    sourceId: modelId,
    source: 'renoda-sam3d',
    modelId,
    upstreamItemId: null,
    familyKey: null,
    status: 'quarantined',
    reasons: ['a02_fit_failed', 'final_a01_missing', 'scale_basis_missing'],
    flags: [
      { code: 'selection_difference', detail: { aSelected: false, bSelected: true } },
      { code: 'mobile_missing', detail: 'NOT_PRODUCED' },
    ],
    selectedSeed: false,
    categorySlug: null,
    mount: null,
    role: 'object',
    originPolicy: 'editor_bbox_bottom_center',
    primary: null,
    mobile: null,
    mobileMissingReason: 'NOT_PRODUCED',
    images: [],
    dimensions: null,
    scaleBasis: null,
    licence: LICENCE.sam,
    modifications: [],
    receipts: { a01: null, a03: [], a04: null, a06: null },
    visual: { state: 'not_checked', ledger: null },
    attestations: {},
    sourceArtifacts: [],
    distinctEligibleImages: 0,
  });
}
/** Owner drop (rejected). */
export function rejectedSam(): A09Record {
  return {
    ...quarantinedSam('toaster-2-slot'),
    sourceId: 'toaster-2-slot',
    status: 'rejected',
    reasons: [
      'a02_fit_failed',
      'final_a01_missing',
      'owner_drop_visual_hold',
      'scale_basis_missing',
    ],
    flags: [{ code: 'mobile_missing', detail: 'NOT_PRODUCED' }],
  };
}
/** Attaches A's per-record source artifacts (every referenced receipt + the pinned inputs). */
export function finishRecord(record: A09Record): A09Record {
  const artifacts: A09Record['sourceArtifacts'] = [];
  for (const [kind, value] of [
    ['final_a01_receipt', record.receipts.a06],
    ['a04_receipt', record.receipts.a04],
    ['original_a01', record.receipts.a01],
    ...record.receipts.a03.map((r) => ['render_receipt', r] as const),
    ['visual_ledger', record.visual.ledger],
  ] as const)
    if (value) artifacts.push({ ...value, kind });
  // A's builder re-cites the final A-01 receipt as the record's approved_nominal evidence.
  if (record.source !== 'abo' && record.scaleBasis && record.receipts.a06)
    artifacts.push({ ...record.receipts.a06, kind: 'approved_nominal' });
  record.sourceArtifacts = [...artifacts, ...inputArtifacts().map(({ bytes: _bytes, ...a }) => a)];
  return record;
}

const count = <T>(rows: T[], key: (row: T) => string) => {
  const result: Record<string, number> = Object.create(null);
  for (const row of rows) result[key(row)] = (result[key(row)] ?? 0) + 1;
  return result;
};
/** Mirrors A's builder: SUMMARY, INPUTS, scale exports and COMPLETED for the given records. */
export interface BundleEdits {
  /** Edits a scale export before it is hashed (record references follow the edited bytes). */
  exports?: (name: string, value: { provenance: string; records: unknown[] }) => void;
  /** Edits the INPUTS artifact list (SUMMARY.inputHashes follows it). */
  inputs?: (artifacts: A09Record['sourceArtifacts']) => void;
}
export function bundleFor(
  records: A09Record[],
  bSelection: string[],
  edits: BundleEdits = {},
): A09FinalBundle {
  records = [...records].sort((a, b) => (a.sourceId < b.sourceId ? -1 : 1));
  const exports: Record<string, Buffer> = {};
  for (const [source, name] of [
    ['renoda-sam3d', 'sam-approved-nominal.json'],
    ['renoda-fixture', 'fixture-approved-nominal.json'],
  ] as const) {
    const value = {
      schemaVersion: 1,
      kind: 'approved_nominal',
      provenance: A09_MEASURED_BASIS_NOTE,
      records: records
        .filter((r) => r.source === source && r.scaleBasis)
        .map((r) => ({ source, modelId: r.modelId, values: r.scaleBasis!.values })) as unknown[],
    };
    edits.exports?.(name, value);
    exports[name] = json(value);
    for (const r of records)
      if (
        r.source === source &&
        r.scaleBasis &&
        !r.sourceArtifacts.some((a) => a.root === 'output')
      )
        r.sourceArtifacts.push({
          root: 'output',
          path: name,
          kind: 'approved_nominal',
          sha256: sha256(exports[name]!),
        });
  }
  const manifest = Buffer.from(records.map((r) => JSON.stringify(r) + '\n').join(''));
  // A's INPUTS.json pins every file the build read (receipts included), keyed by root/path.
  const pinned = new Map<string, A09Record['sourceArtifacts'][number]>();
  for (const a of inputArtifacts()) pinned.set(a09RefKey(a), a);
  for (const r of records)
    for (const a of r.sourceArtifacts)
      if (a.root !== 'output' && !pinned.has(a09RefKey(a))) pinned.set(a09RefKey(a), a);
  const inputs = [...pinned.values()];
  edits.inputs?.(inputs);
  inputs.sort((a, b) => (a09RefKey(a) < a09RefKey(b) ? -1 : 1));
  const reasons: Record<string, string[]> = Object.create(null);
  const flags: Record<string, string[]> = Object.create(null);
  for (const r of records) {
    if (r.status !== 'accepted')
      for (const code of r.reasons) (reasons[code] ??= []).push(r.sourceId);
    for (const f of r.flags) (flags[f.code] ??= []).push(r.sourceId);
  }
  const selected = new Set(records.filter((r) => r.selectedSeed).map((r) => r.sourceId));
  const summary = {
    schema: A09_SCHEMA,
    records: records.length,
    expectedVisualNotCheckedBaseline: 76,
    observedA08aVisualNotChecked: 76,
    declaredRoots: ['abo', 'catalog', 'fixtures', 'output', 'sam'],
    sources: count(records, (r) => r.source),
    statuses: count(records, (r) => r.status),
    sourceStatusCounts: Object.fromEntries(
      ['abo', 'renoda-fixture', 'renoda-sam3d'].map((s) => [
        s,
        count(
          records.filter((r) => r.source === s),
          (r) => r.status,
        ),
      ]),
    ),
    quarantinesAndRejections: reasons,
    flags,
    categoryConflictIds: records
      .filter((r) => r.flags.some((f) => f.code === 'category_review_vs_sparse_metadata_conflict'))
      .map((r) => r.sourceId),
    selectionDiff: {
      aOnly: [...selected].filter((id) => !bSelection.includes(id)).sort(),
      bOnly: bSelection.filter((id) => !selected.has(id)).sort(),
    },
    bPhotoFailureListCount: 0,
    bPhotoFailuresAbsentFromUniverse: [],
    photoCrosswalk: records
      .filter((r) => r.photoCrosswalk)
      .map((r) => ({
        sourceId: r.sourceId,
        ...r.photoCrosswalk,
        distinctEligible: r.distinctEligibleImages,
      })),
    information: {
      ownerApprovedMeasuredScaleBasis: {
        basisNote: A09_MEASURED_BASIS_NOTE,
        sources: {
          'renoda-sam3d': records
            .filter((r) => r.source === 'renoda-sam3d' && r.scaleBasis)
            .map((r) => r.sourceId),
          'renoda-fixture': records
            .filter((r) => r.source === 'renoda-fixture' && r.scaleBasis)
            .map((r) => r.sourceId),
        },
      },
    },
    inputHashes: inputs,
    importReady: false,
    manifestSha256: sha256(manifest),
  };
  const files: Record<A09FinalFile, Buffer> = {
    'A-09-final-manifest-report.md': Buffer.from('# A-09 final manifest report (synthetic)\n'),
    'INPUTS.json': json({ schema: 'keyif.a09-input-pins/1', artifacts: inputs }),
    'SUMMARY.json': json(summary),
    'final-manifest-v1.jsonl': manifest,
    'fixture-approved-nominal.json': exports['fixture-approved-nominal.json']!,
    'sam-approved-nominal.json': exports['sam-approved-nominal.json']!,
  };
  const completed = json({
    schema: A09_SCHEMA,
    files: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha256(bytes)])),
  });
  return { completed, completedSha256: sha256(completed), files, manifestSha256: sha256(manifest) };
}

export const standardRecords = () => [
  aboRecord(),
  fixtureRecord(),
  samRecord(),
  quarantinedSam(),
  rejectedSam(),
];
/** B's revision-2 selection: ABO + fixture + washer + basin (A did not produce the basin). */
export const R2_IDS = [
  'abo-B000000001',
  'fixture-panel-radiator-600',
  'washer-front-white',
  'basin-pedestal',
];
export const SELECTION_ARTIFACT = {
  path: 'control/selection-inputs.json',
  sha256: sha256('r2 inputs'),
  kind: 'source_list' as const,
};
export function selectionR2(): Selection {
  const records = [
    { source: 'abo' as const, modelId: 'B000000001' },
    { source: 'renoda-fixture' as const, modelId: 'panel-radiator-600' },
    { source: 'renoda-sam3d' as const, modelId: 'basin-pedestal' },
    { source: 'renoda-sam3d' as const, modelId: 'washer-front-white' },
  ];
  return {
    schemaVersion: 1,
    revision: 'r2-synthetic',
    sourceArtifacts: [SELECTION_ARTIFACT],
    records,
    policy: { revision: 2, reason: 'owner 2026-10-24: openings (CV2-04)', excluded: [] },
  };
}
/** Every reference verified at its declared digest (what a clean CLI re-hash returns). */
export function verifyAll(bundle: A09FinalBundle, records: A09Record[]) {
  void bundle;
  const result = new Map<string, { sha256: string } | { error: string }>();
  for (const r of records)
    for (const value of [
      r.primary,
      r.mobile,
      ...r.images,
      r.receipts.a01,
      ...r.receipts.a03,
      r.receipts.a04,
      r.receipts.a06,
      r.visual.ledger,
      ...r.modifications.map((m) => m.receipt),
      ...r.sourceArtifacts.filter((a) => a.root !== 'output'),
    ])
      if (value) result.set(a09RefKey(value), { sha256: value.sha256 });
  return result;
}
/** B's own inspector facts for the given records, measured exactly at A's expectations. */
export function factsFor(records: A09Record[], aliases: A09Aliases = ALIASES) {
  const measured = (value: NonNullable<A09Record['primary']>): AssetFacts => ({
    path: a09InspectorPath(value, aliases),
    sha256: value.sha256,
    bytes: value.bytes,
    triangles: value.triangles,
    maxTexturePx: value.maxTexturePx,
    unreadableTexture: false,
    pbr: { everyPrimitiveHasMaterial: true, unlit: false, materialCount: 1, primitiveCount: 1 },
    bounds: structuredClone(value.bounds),
    origin: 'measured_bounds',
  });
  return records.map((r) => ({
    source: r.source,
    modelId: r.modelId,
    status: 'ok',
    facts: {
      ...(r.primary ? { primary: measured(r.primary) } : {}),
      ...(r.mobile
        ? { mobile: measured(r.mobile) }
        : r.mobileMissingReason === 'BOUNDS_DRIFT' ||
            r.mobileMissingReason === 'MOBILE_DERIVATIVE_FAILED'
          ? { mobile: { derivation: 'worker' as const, reason: r.mobileMissingReason } }
          : {}),
      images: r.images.map((i) => ({
        path: a09InspectorPath(i, aliases),
        sha256: i.sha256,
        bytes: i.bytes,
        width: i.width,
        height: i.height,
        role: i.role,
      })),
      errors: [],
    },
  }));
}
export const ABO_MAPPED_ARTIFACT = {
  path: 'control/abo-mapped.json',
  sha256: sha256(INPUT_FILES.abo_mapped!.bytes),
  kind: 'source_list' as const,
};
export function context(overrides: Partial<A09AdapterContext> = {}): A09AdapterContext {
  return {
    revision: 'a09-synthetic',
    sourceArtifacts: [ABO_MAPPED_ARTIFACT, SELECTION_ARTIFACT],
    categoryRoles: ROLES,
    canonicalLeaves: LEAVES,
    registry: createAboRegistry(ABO_FAMILIES, 'r1', {
      path: 'control/abo-families.json',
      sha256: sha256(INPUT_FILES.abo_families!.bytes),
    }),
    selection: selectionR2(),
    aboMapped: ABO_MAPPED,
    aboMappedSha256: sha256(INPUT_FILES.abo_mapped!.bytes),
    samSources: SAM_SOURCES,
    fixtureKinds: { 'panel-radiator-600': 'panel_radiator' },
    aliases: ALIASES,
    ...overrides,
  };
}
/** One call: records → bundle + context with clean verification and facts. */
export function scenario(records = standardRecords(), overrides: Partial<A09AdapterContext> = {}) {
  const bundle = bundleFor(records, R2_IDS);
  return {
    bundle,
    records,
    ctx: context({
      verification: verifyAll(bundle, records),
      processedFacts: factsFor(records),
      ...overrides,
    }),
  };
}
export { stableJson };

/** CV2-05a7: the committed base expectations (read only; never edited by tests). */
export const EXPECTATIONS_BYTES = readFileSync(
  new URL('../../../../tools/catalog-cv2/cv2-05a7-base-expectations.json', import.meta.url),
);
export const SUPPLEMENT_IDS: readonly string[] = Object.keys(
  (JSON.parse(EXPECTATIONS_BYTES.toString('utf8')) as { items: Record<string, unknown> }).items,
);
const isFixtureId = (id: string) => id.startsWith('fixture-');
/** A base (final-v1) record exactly as the committed expectations describe it. */
export function baseExpectedRecord(sourceId: string): A09Record {
  const fixture = isFixtureId(sourceId);
  const modelId = fixture ? sourceId.slice('fixture-'.length) : sourceId;
  const record = quarantinedSam(modelId);
  return finishRecord({
    ...record,
    sourceId,
    source: fixture ? 'renoda-fixture' : 'renoda-sam3d',
    reasons: fixture
      ? ['excluded_binding', 'final_a01_missing', 'scale_basis_missing']
      : ['a02_fit_failed', 'final_a01_missing', 'scale_basis_missing'],
    flags: fixture
      ? [{ code: 'selection_difference', detail: { aSelected: false, bSelected: true } }]
      : [
          { code: 'image_set_pending', detail: { distinctEligible: 1, required: 2 } },
          { code: 'sam_room_render_pending', detail: 'A-09c room render not supplied' },
          { code: 'selection_difference', detail: { aSelected: false, bSelected: true } },
        ],
    ...(fixture ? { licence: { ...LICENCE.render } } : {}),
  });
}
/** A supplement record that stayed quarantined (C7), e.g. for a broken scale lineage. */
export function quarantinedSupplement(
  sourceId: string,
  reasons = ['cv2_05a7_scale_lineage_broken'],
) {
  return { ...baseExpectedRecord(sourceId), reasons };
}
/** The supplement records: the K1 basin and one hob complete; the rest stay quarantined. */
export function supplementRecords(): A09Record[] {
  return SUPPLEMENT_IDS.map((id) => {
    if (id === 'basin-countertop-rect') {
      const basin = samRecord(id, { width: 0.571, depth: 0.42, height: 0.115 });
      basin.categorySlug = 'lavabo';
      basin.mount = 'surface';
      // B's selection view includes it, so A raises no selection difference here.
      basin.flags = basin.flags.filter((f) => f.code !== 'selection_difference');
      return basin;
    }
    if (id === 'fixture-hob-ceramic-60')
      return fixtureRecord('hob-ceramic-60', {
        categorySlug: 'ocak',
        mount: 'surface',
        dims: { width: 0.59, depth: 0.52, height: 0.05 },
      });
    return quarantinedSupplement(id);
  });
}
/** B's selection view used by A's selection flags for these bundles. */
export const SUPPLEMENT_B_SELECTION = [...new Set([...R2_IDS, ...SUPPLEMENT_IDS])];
export function supplementBaseRecords(): A09Record[] {
  return [
    aboRecord(),
    fixtureRecord(),
    samRecord(),
    rejectedSam(),
    ...SUPPLEMENT_IDS.map(baseExpectedRecord),
  ];
}
/** Base + supplement with clean verification and facts over the merged records. */
export function supplementScenario(
  options: {
    base?: A09Record[];
    supplement?: A09Record[];
    overrides?: Partial<A09AdapterContext>;
    edits?: BundleEdits;
  } = {},
) {
  const base = options.base ?? supplementBaseRecords();
  const supp = options.supplement ?? supplementRecords();
  const bundle = bundleFor(base, SUPPLEMENT_B_SELECTION);
  const supplementBundle = bundleFor(supp, SUPPLEMENT_B_SELECTION, options.edits);
  const replaced = new Map(supp.map((r) => [r.sourceId, r]));
  const merged = base.map((r) => replaced.get(r.sourceId) ?? r);
  const verification = verifyAll(bundle, merged);
  return {
    bundle,
    supplementBundle,
    merged,
    ctx: context({
      verification,
      processedFacts: factsFor(merged),
      fixtureKinds: {
        'panel-radiator-600': 'panel_radiator',
        'hob-ceramic-60': 'hob',
        'hob-gas-60': 'hob',
      },
      supplement: { bundle: supplementBundle, expectations: EXPECTATIONS_BYTES },
      ...options.overrides,
    }),
  };
}
