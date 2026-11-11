import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  a09ExpectedRefs,
  A09_REVIEWED_PINS,
  BULK_FAMILIES_INPUT_KIND,
  ArtifactSchema,
  createAboRegistry,
  createSelectionRevision3,
  selectionCounts,
  SelectionSchema,
  sha256,
  stableJson,
  type A09Record,
  type A09ReviewedPins,
  type BulkReviewedPins,
} from '@keyif/catalog-manifest';
import {
  checkAdmissionEquality,
  deriveR4Freeze,
  diffRun1bRun2,
  type R4FreezePins,
} from '@keyif/catalog-manifest/r4-freeze';
import type { BulkReviewedData } from '@keyif/catalog-manifest/bulk-import';
import { runCli } from './cli.js';
import { runA09Mode } from './a09-cli.js';
import { normalizedPath, readUnderRoot } from './inspect.js';
import { a09Descriptors } from './a09-io.js';
import { descriptorJsonl } from './descriptors.js';
import {
  ABO_FAMILIES,
  ABO_MAPPED,
  ALIASES,
  aboRecord,
  bundleFor,
  factsFor,
  fileBytes,
  fixtureRecord,
  quarantinedSam,
  R2_IDS,
  rejectedSam,
  ROLES,
  SAM_SOURCES,
  samRecord,
  finishRecord,
  ref,
  EXPECTATIONS_BYTES,
  SELECTION_ARTIFACT,
  selectionR2,
  SUPPLEMENT_B_SELECTION,
  supplementBaseRecords,
  supplementRecords,
} from '../../../../packages/catalog-manifest/src/testing/a09-synthetic';
import {
  additionsBundle,
  BULK_CANDIDATES_SHA,
  BULK_POLICY_SHA,
  bulkRecord,
  pinsFor,
  siblingBytes,
} from '../../../../packages/catalog-manifest/src/testing/bulk-synthetic';

const roots: string[] = [];
const FINAL = `${ALIASES.catalog}/a09-20261026/final-v1`;
async function put(root: string, path: string, bytes: Buffer | string) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), bytes, { mode: 0o600 });
}
/** Synthetic A-09 tree under aliased roots plus B's control inputs (never A's real data). */
async function fixture(
  mutate?: (records: A09Record[]) => void,
  withSupplement?: { base: A09Record[]; supplement: A09Record[] },
) {
  const root = await mkdtemp(join(tmpdir(), 'cv2-05a5-cli-'));
  roots.push(root);
  const base = withSupplement?.base ?? [
    aboRecord(),
    fixtureRecord(),
    samRecord(),
    quarantinedSam(),
    rejectedSam(),
  ];
  mutate?.(base);
  const selectionView = withSupplement ? SUPPLEMENT_B_SELECTION : R2_IDS;
  const bundle = bundleFor(base, selectionView);
  const supplementBundle = withSupplement
    ? bundleFor(withSupplement.supplement, selectionView)
    : undefined;
  const replaced = new Map((withSupplement?.supplement ?? []).map((r) => [r.sourceId, r]));
  const records = base.map((r) => replaced.get(r.sourceId) ?? r);
  for (const set of [base, withSupplement?.supplement ?? []])
    for (const ref of a09ExpectedRefs(set).values())
      if (!`${ALIASES[ref.root]}/${ref.path}`.startsWith(`${FINAL}/`))
        await put(root, `${ALIASES[ref.root]}/${ref.path}`, fileBytes(ref.root, ref.path));
  for (const [dir, written] of [
    [FINAL, bundle],
    ...(supplementBundle ? [[SUPPLEMENT, supplementBundle] as const] : []),
  ] as const) {
    for (const [name, bytes] of Object.entries(written.files))
      await put(root, `${dir}/${name}`, Buffer.from(bytes));
    await put(root, `${dir}/COMPLETED.json`, Buffer.from(written.completed));
  }
  if (withSupplement) await put(root, EXPECTATIONS, EXPECTATIONS_BYTES);
  const selection = selectionR2();
  // The revision-2 selection's own provenance file (K4: read and hash-checked by the dry-run).
  await put(root, SELECTION_ARTIFACT.path, 'r2 inputs');
  const control: Record<string, unknown> = {
    'mapped.json': ABO_MAPPED,
    'families.json': ABO_FAMILIES,
    'sam.json': SAM_SOURCES,
    'roles.json': ROLES,
    'categories.json': {
      categories: Object.keys(ROLES).map((slug) => ({ slug, parentSlug: null })),
    },
    'selection-r2.json': selection,
  };
  // Revision 3 over the synthetic revision-2 base (the washer is an owner drop), K1 and K8 inputs.
  const r3 = createSelectionRevision3({
    base: selection,
    revision: 'r3-synthetic',
    reason: 'owner 2026-10-26: A-09 final facts',
    changes: [
      {
        source: 'renoda-sam3d',
        modelId: 'washer-front-white',
        change: 'drop',
        reason: 'owner drop (synthetic)',
      },
    ],
    sourceArtifacts: selection.sourceArtifacts,
  });
  control['selection-r3.json'] = r3;
  control['overrides.json'] = emptyOverrides();
  control['equivalents.json'] = emptyEquivalents();
  for (const [name, value] of Object.entries(control))
    // B's identity inputs are byte-identical to the copies A pinned (JSON.stringify, as A's pack).
    await put(
      root,
      `control/${name}`,
      name.startsWith('selection-') ||
        name.endsWith('overrides.json') ||
        name.endsWith('equivalents.json')
        ? stableJson(value)
        : JSON.stringify(value),
    );
  // Facts as the inspector would write them: bound to the descriptor file B regenerates (K5).
  const ordered = [...records].sort((a, b) => (a.sourceId < b.sourceId ? -1 : 1));
  const descriptors = a09Descriptors(ordered, ALIASES);
  const facts = factsFor(records);
  for (const [source, name] of [
    ['abo', 'facts-abo.json'],
    ['renoda-fixture', 'facts-fixtures.json'],
    ['renoda-sam3d', 'facts-sam.json'],
  ] as const)
    await put(
      root,
      `control/${name}`,
      JSON.stringify({
        schemaVersion: 1,
        inputArtifact: {
          path: `control/generated/a09-${source}-descriptors.jsonl`,
          sha256: sha256(descriptorJsonl(descriptors.filter((row) => row.source === source))),
          kind: 'source_list',
        },
        records: facts.filter((f) => f.source === source),
        descriptorErrors: [],
      }),
    );
  await mkdir(join(root, 'out'));
  return { root, records, bundle, supplementBundle, selection, r3 };
}
const emptyOverrides = () => ({ schemaVersion: 1, revision: 'overrides-synthetic', overrides: [] });
const equivalentsFile = (items: unknown[] = []) => ({
  spec: 'CV2-05a6',
  date: '2026-10-26',
  units: 'metres',
  axes: 'width = X, depth = Z (front-back), height = Y',
  scaleRule: 'uniform',
  residualRule: 'informational',
  items,
});
const emptyEquivalents = () => equivalentsFile();
const SUPPLEMENT = `${ALIASES.catalog}/cv2-05a7-20261026/supplement-v1`;
const EXPECTATIONS = `${ALIASES.catalog}/cv2-05a7-20261026/control-v1/cv2-05a7-base-expectations.json`;
const supplementArgs = (pins: Pins) => [
  '--supplement',
  SUPPLEMENT,
  '--supplement-manifest-sha256',
  pins.manifestSha256,
  '--supplement-completed-sha256',
  pins.completedSha256,
  '--supplement-expectations',
  EXPECTATIONS,
];
const aliasArgs = () => [
  '--alias-catalog',
  ALIASES.catalog,
  '--alias-abo',
  ALIASES.abo,
  '--alias-fixtures',
  ALIASES.fixtures,
  '--alias-sam',
  ALIASES.sam,
];
type Pins = { manifestSha256: string; completedSha256: string };
const descriptorArgs = (root: string, pins: Pins, out = 'out') => [
  'a09-descriptors',
  '--root',
  root,
  '--final',
  FINAL,
  '--manifest-sha256',
  pins.manifestSha256,
  '--completed-sha256',
  pins.completedSha256,
  ...aliasArgs(),
  '--out-dir',
  join(root, out),
];
interface DryOpts {
  selection?: string;
  overrides?: string;
  equivalents?: string;
  extra?: string[];
}
const fileSha = async (root: string, name: string) =>
  sha256(await readFile(join(root, 'control', name)));
/** Synthetic reviewed pins computed from the files under control/ (never the real pins). */
async function reviewedPinsFor(root: string, opts: DryOpts = {}): Promise<A09ReviewedPins> {
  const name = opts.selection ?? 'selection-r3.json';
  const selection = SelectionSchema.parse(
    JSON.parse(await readFile(join(root, 'control', name), 'utf8')),
  );
  const policy = selection.policy;
  return {
    selection: {
      sha256: await fileSha(root, name),
      base:
        policy?.revision === 3
          ? policy.base
          : { revision: selection.revision, sha256: sha256(stableJson(selection)) },
      expectedCounts: selectionCounts(selection),
      total: selection.records.length,
    },
    categoryOverridesSha256: await fileSha(root, opts.overrides ?? 'overrides.json'),
    samEquivalentsSha256: await fileSha(root, opts.equivalents ?? 'equivalents.json'),
  };
}
async function dryRunArgs(root: string, pins: Pins, out: string, opts: DryOpts = {}) {
  const selection = opts.selection ?? 'selection-r3.json';
  const overrides = opts.overrides ?? 'overrides.json';
  const equivalents = opts.equivalents ?? 'equivalents.json';
  return [
    'a09-dry-run',
    '--root',
    root,
    '--final',
    FINAL,
    '--manifest-sha256',
    pins.manifestSha256,
    '--completed-sha256',
    pins.completedSha256,
    ...aliasArgs(),
    '--mapped',
    'control/mapped.json',
    '--families',
    'control/families.json',
    '--sam',
    'control/sam.json',
    '--roles',
    'control/roles.json',
    '--categories',
    'control/categories.json',
    '--selection',
    `control/${selection}`,
    '--selection-sha256',
    await fileSha(root, selection),
    '--base-selection',
    'control/selection-r2.json',
    '--category-overrides',
    `control/${overrides}`,
    '--category-overrides-sha256',
    await fileSha(root, overrides),
    '--equivalents',
    `control/${equivalents}`,
    '--equivalents-sha256',
    await fileSha(root, equivalents),
    '--facts-abo',
    'control/facts-abo.json',
    '--facts-fixtures',
    'control/facts-fixtures.json',
    '--facts-sam',
    'control/facts-sam.json',
    '--revision',
    'a09-synthetic',
    '--manifest-out',
    join(root, out, 'manifests.json'),
    '--report-out',
    join(root, out, 'report.json'),
    '--registry-out',
    join(root, out, 'registry.json'),
    ...(opts.extra ?? []),
  ];
}
/** Runs the dry-run with injected pins (F1); cli.ts itself can only use the reviewed pins. */
async function runDry(argv: string[], root: string, opts: DryOpts = {}, pins?: A09ReviewedPins) {
  const flags = new Map<string, string>();
  for (let i = 1; i < argv.length; i += 2) flags.set(argv[i]!, argv[i + 1]!);
  const take = (key: string, optional = false): string => {
    const value = flags.get(key);
    flags.delete(key);
    if (!value && !optional) throw new Error('missing_cli_flag');
    return value ?? '';
  };
  const base = resolve(take('--root'));
  return runA09Mode(
    'a09-dry-run',
    {
      root: base,
      take,
      finishFlags: () => {
        if (flags.size) throw new Error('unknown_cli_flags');
      },
      load: async (argument, kind = 'source_list', readCap = 32 * 1024 * 1024) => {
        const path = normalizedPath(base, argument);
        const bytes = await readUnderRoot(base, path, { hardReadCap: readCap });
        return { bytes, artifact: ArtifactSchema.parse({ path, sha256: sha256(bytes), kind }) };
      },
    },
    pins ?? (await reviewedPinsFor(root, opts)),
  );
}
const without = (args: string[], flag: string) => {
  const i = args.indexOf(flag);
  return [...args.slice(0, i), ...args.slice(i + 2)];
};
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('a09-parse (K9 read-only step)', () => {
  const parseArgs = (root: string, pins: Pins) => [
    'a09-parse',
    '--root',
    root,
    '--final',
    FINAL,
    '--manifest-sha256',
    pins.manifestSha256,
    '--completed-sha256',
    pins.completedSha256,
  ];
  it('parses the bound final directory only and prints counts', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { root, bundle } = await fixture();
    // No asset is read: the A asset trees outside the final directory are removed first.
    for (const alias of [ALIASES.abo, ALIASES.fixtures, ALIASES.sam])
      await rm(join(root, alias), { recursive: true, force: true });
    expect(await runCli(parseArgs(root, bundle))).toBe(0);
    const printed = JSON.parse(String(info.mock.calls.at(-1)![0]));
    expect(printed).toMatchObject({
      mode: 'a09-parse',
      manifestSha256: bundle.manifestSha256,
      completedSha256: bundle.completedSha256,
      records: 5,
      sources: { abo: 1, 'renoda-fixture': 1, 'renoda-sam3d': 3 },
      statuses: { accepted: 3, quarantined: 1, rejected: 1 },
    });
    expect(printed.flags.mobile_missing).toBe(3);
    expect(printed.reasons.owner_drop_visual_hold).toBe(1);
    expect(printed.references).toBeGreaterThan(20);
    expect(await readdir(join(root, 'out'))).toEqual([]);
  });
  it('fails with the structural code and refuses extra flags', async () => {
    const { root, bundle } = await fixture();
    await expect(
      runCli(parseArgs(root, { ...bundle, completedSha256: sha256('other') })),
    ).rejects.toThrow('a09_completed_pin_mismatch');
    await expect(runCli([...parseArgs(root, bundle), '--alias-sam', ALIASES.sam])).rejects.toThrow(
      'unknown_cli_flags',
    );
  });
});

describe('a09-descriptors (CV2-05a5 C8)', () => {
  it('verifies COMPLETED and every reference, then writes aliased inspector descriptors', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { root, bundle } = await fixture();
    expect(await runCli(descriptorArgs(root, bundle))).toBe(0);
    const verification = JSON.parse(
      await readFile(join(root, 'out/a09-verification.json'), 'utf8'),
    );
    expect(verification.failed).toEqual([]);
    expect(verification.references.length).toBeGreaterThan(20);
    expect((await stat(join(root, 'out/a09-sam3d-descriptors.jsonl'))).mode & 0o777).toBe(0o600);
    const sam = (await readFile(join(root, 'out/a09-sam3d-descriptors.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const washer = sam.find((row) => row.modelId === 'washer-front-white');
    expect(washer.primary.path).toBe('a09/catalog/a06/washer-front-white/primary.glb');
    expect(washer.mobile).toEqual({ derivation: 'worker', reason: 'MOBILE_DERIVATIVE_FAILED' });
    expect(washer.images.map((i: { path: string }) => i.path)).toEqual([
      'a09/sam/out/washer-front-white-studio.png',
      'a09/catalog/a09c/washer-front-white/room.png',
    ]);
    const basin = sam.find((row) => row.modelId === 'basin-pedestal');
    expect(basin.primary.path).toBe('a09-missing/basin-pedestal/primary.glb');
    expect(basin.mobile.path).toBe('a09-missing/basin-pedestal/mobile.glb');
    expect(basin.status).toBe('review');
    const abo = JSON.parse(
      (await readFile(join(root, 'out/a09-abo-descriptors.jsonl'), 'utf8')).trim(),
    );
    expect(abo.images[0].path).toBe('a09/abo/out/img/B000000001-1.jpg');
  });
  it('records a tampered receipt as hash_mismatch and the dry-run blocks only that record', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { root, bundle, records } = await fixture();
    const a04 = records[0]!.receipts.a04!;
    await writeFile(join(root, ALIASES.catalog, a04.path), 'tampered');
    expect(await runCli(descriptorArgs(root, bundle))).toBe(2);
    const verification = JSON.parse(
      await readFile(join(root, 'out/a09-verification.json'), 'utf8'),
    );
    expect(verification.failed).toEqual([`catalog:${a04.path}`]);
    await mkdir(join(root, 'dry'));
    expect(await runDry(await dryRunArgs(root, bundle, 'dry'), root)).toBe(2);
    const report = JSON.parse(await readFile(join(root, 'dry/report.json'), 'utf8'));
    const reasons = (id: string) =>
      report.gate.records.find((r: { id: string }) => r.id === id).reasons;
    expect(reasons('abo:B000000001')).toContain('hash_mismatch');
    expect(reasons('renoda-fixture:panel-radiator-600')).toEqual([]);
  });
  it('fails closed on COMPLETED problems, unbound files, the manifest pin and alias overlap', async () => {
    const { root, bundle } = await fixture();
    await writeFile(join(root, FINAL, 'SUMMARY.json'), '{}');
    await expect(runCli(descriptorArgs(root, bundle))).rejects.toThrow('hash_mismatch');
    const second = await fixture();
    await writeFile(join(second.root, FINAL, 'extra.json'), '{}');
    await expect(runCli(descriptorArgs(second.root, second.bundle))).rejects.toThrow(
      'a09_unbound_file',
    );
    const third = await fixture();
    await expect(
      runCli(
        descriptorArgs(third.root, {
          ...third.bundle,
          manifestSha256: sha256('not the reviewed pin'),
        }),
      ),
    ).rejects.toThrow('a09_manifest_pin_mismatch');
    const args = descriptorArgs(third.root, third.bundle);
    args[args.indexOf('--alias-sam') + 1] = 'a09/catalog/sam';
    await expect(runCli(args)).rejects.toThrow('a09_alias_overlap');
    await rm(join(third.root, FINAL, 'COMPLETED.json'));
    await expect(runCli(descriptorArgs(third.root, third.bundle))).rejects.toThrow(
      'a09_unbound_file',
    );
  });
  it('never follows a symlink inside an aliased root', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { root, bundle, records } = await fixture();
    const image = records[0]!.images[0]!;
    const target = join(root, ALIASES.abo, image.path);
    await rm(target);
    await symlink(join(root, 'control/mapped.json'), target);
    expect(await runCli(descriptorArgs(root, bundle))).toBe(2);
    const verification = JSON.parse(
      await readFile(join(root, 'out/a09-verification.json'), 'utf8'),
    );
    expect(
      verification.references.find((r: { path: string }) => r.path === `abo:${image.path}`).error,
    ).toBe('symlink_not_allowed');
  });
});

describe('a09-dry-run', () => {
  it('runs adapter + gate deterministically on the pinned revision 3', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { root, bundle } = await fixture();
    await mkdir(join(root, 'a'));
    await mkdir(join(root, 'b'));
    expect(await runDry(await dryRunArgs(root, bundle, 'a'), root)).toBe(2);
    expect(await runDry(await dryRunArgs(root, bundle, 'b'), root)).toBe(2);
    for (const name of ['manifests.json', 'report.json', 'registry.json'])
      expect(await readFile(join(root, 'b', name), 'utf8')).toBe(
        await readFile(join(root, 'a', name), 'utf8'),
      );
    const report = JSON.parse(await readFile(join(root, 'a/report.json'), 'utf8'));
    expect(report.gate.seedBlockers).toEqual(['renoda-sam3d:basin-pedestal']);
    expect(report.inputPins.categoryRolesMatchesA).toBe(true);
    expect(report.adapter.selection.policyRevision).toBe(3);
    // A second pinned revision 3 that also drops the basin is admissible.
    const base = SelectionSchema.parse(
      JSON.parse(await readFile(join(root, 'control/selection-r2.json'), 'utf8')),
    );
    const r3 = createSelectionRevision3({
      base,
      revision: 'r3-synthetic-basin',
      reason: 'owner 2026-10-26: A-09 final facts',
      changes: [
        { source: 'renoda-sam3d', modelId: 'basin-pedestal', change: 'drop', reason: 'A-02 fit' },
      ],
      sourceArtifacts: base.sourceArtifacts,
    });
    await put(root, 'control/selection-r3b.json', stableJson(r3));
    await mkdir(join(root, 'c'));
    const opts = { selection: 'selection-r3b.json' };
    expect(await runDry(await dryRunArgs(root, bundle, 'c', opts), root, opts)).toBe(0);
    const admitted = JSON.parse(await readFile(join(root, 'c/report.json'), 'utf8'));
    expect(admitted.gate.seedAdmissible).toBe(true);
    expect(admitted.adapter.selection.policyRevision).toBe(3);
  });
  it('refuses a revision-2 selection and a revision 3 that does not follow from its base', async () => {
    const { root, bundle } = await fixture();
    await mkdir(join(root, 'r'));
    // Revision 2 is no longer accepted, even with a matching pin.
    const r2 = { selection: 'selection-r2.json' };
    await expect(runDry(await dryRunArgs(root, bundle, 'r', r2), root, r2)).rejects.toThrow(
      'selection_revision_invalid',
    );
    // A different base file fails the pinned base check.
    const tampered = SelectionSchema.parse(
      JSON.parse(await readFile(join(root, 'control/selection-r2.json'), 'utf8')),
    );
    await put(root, 'control/selection-r2.json', stableJson({ ...tampered, revision: 'r2-other' }));
    await expect(runDry(await dryRunArgs(root, bundle, 'r'), root)).rejects.toThrow(
      'selection_base_mismatch',
    );
  });
  it('requires every reviewed input flag', async () => {
    const { root, bundle } = await fixture();
    await mkdir(join(root, 'm'));
    const args = await dryRunArgs(root, bundle, 'm');
    for (const flag of [
      '--base-selection',
      '--category-overrides',
      '--category-overrides-sha256',
      '--equivalents',
      '--equivalents-sha256',
      '--selection-sha256',
    ])
      await expect(runDry(without(args, flag), root)).rejects.toThrow('missing_cli_flag');
  });
  it('pins selection, overrides and equivalents in code, never from a flag', async () => {
    const { root, bundle } = await fixture();
    await mkdir(join(root, 'p'));
    const args = await dryRunArgs(root, bundle, 'p');
    const flagged = (flag: string) => {
      const copy = [...args];
      copy[copy.indexOf(flag) + 1] = sha256('other');
      return copy;
    };
    await expect(runDry(flagged('--selection-sha256'), root)).rejects.toThrow(
      'selection_pin_mismatch',
    );
    await expect(runDry(flagged('--category-overrides-sha256'), root)).rejects.toThrow(
      'category_overrides_pin_mismatch',
    );
    await expect(runDry(flagged('--equivalents-sha256'), root)).rejects.toThrow(
      'sam_equivalents_pin_mismatch',
    );
    // Flags that equal the bytes on disk still lose against a different pin.
    const pins = await reviewedPinsFor(root);
    await expect(
      runDry(args, root, {}, { ...pins, selection: { ...pins.selection, sha256: sha256('x') } }),
    ).rejects.toThrow('selection_pin_mismatch');
    await expect(
      runDry(args, root, {}, { ...pins, categoryOverridesSha256: sha256('x') }),
    ).rejects.toThrow('category_overrides_pin_mismatch');
    await expect(
      runDry(args, root, {}, { ...pins, samEquivalentsSha256: sha256('x') }),
    ).rejects.toThrow('sam_equivalents_pin_mismatch');
    // Bytes that changed after the pin was taken fail the loaders.
    await writeFile(
      join(root, 'control/overrides.json'),
      stableJson({ ...emptyOverrides(), revision: 'changed' }),
    );
    const changed = await dryRunArgs(root, bundle, 'p');
    await expect(runDry(changed, root, {}, pins)).rejects.toThrow(
      'category_overrides_pin_mismatch',
    );
    // The production pins reject synthetic inputs, and the loader's flag check needs no injection.
    await expect(runDry(changed, root, {}, A09_REVIEWED_PINS)).rejects.toThrow(
      'selection_pin_mismatch',
    );
  });
  it('uses the production pins through the real runCli entry point', async () => {
    const { root, bundle } = await fixture();
    await mkdir(join(root, 'real'));
    // Synthetic inputs can never satisfy the reviewed pins, and no flag can inject another set.
    await expect(runCli(await dryRunArgs(root, bundle, 'real'))).rejects.toThrow(
      'selection_pin_mismatch',
    );
    expect(await readdir(join(root, 'real'))).toEqual([]);
  });
  it("refuses B inputs that differ from A's pinned copies", async () => {
    const { root, bundle } = await fixture();
    await mkdir(join(root, 'd'));
    await writeFile(join(root, 'control/mapped.json'), JSON.stringify([...ABO_MAPPED].reverse()));
    await expect(runDry(await dryRunArgs(root, bundle, 'd'), root)).rejects.toThrow(
      'a09_input_pin_mismatch',
    );
  });
  it('binds facts to regenerated descriptors and loads the selection provenance (K4, K5)', async () => {
    const { root, bundle } = await fixture();
    await mkdir(join(root, 'e'));
    const facts = JSON.parse(await readFile(join(root, 'control/facts-sam.json'), 'utf8'));
    facts.inputArtifact.sha256 = sha256('other descriptors');
    await writeFile(join(root, 'control/facts-sam.json'), JSON.stringify(facts));
    await expect(runDry(await dryRunArgs(root, bundle, 'e'), root)).rejects.toThrow(
      'facts_descriptor_mismatch',
    );
    const second = await fixture();
    await mkdir(join(second.root, 'e'));
    await writeFile(join(second.root, SELECTION_ARTIFACT.path), 'changed');
    await expect(
      runDry(await dryRunArgs(second.root, second.bundle, 'e'), second.root),
    ).rejects.toThrow('selection_artifact_mismatch');
  });
  it('records facts and fixture inputs as evidence and uses the pinned equivalents', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { root, bundle } = await fixture();
    const equivalents = stableJson(
      equivalentsFile([
        {
          id: 'washer-front-white',
          equivalent: {
            name: 'Example washer',
            url: 'https://example.test/w',
            width: 0.6,
            depth: 0.58,
            height: 0.85,
            sourceKind: 'manufacturer',
          },
          modelDims: { width: 0.6, depth: 0.58, height: 0.85 },
          scale: 1,
          finalDims: { width: 0.6, depth: 0.58, height: 0.85 },
          residual: { width: 0, depth: 0, height: 0 },
          maxAbsResidual: 0,
        },
      ]),
    );
    await put(root, 'control/equivalents-washer.json', equivalents);
    await mkdir(join(root, 'f'));
    const opts = { equivalents: 'equivalents-washer.json' };
    expect(await runDry(await dryRunArgs(root, bundle, 'f', opts), root, opts)).toBe(2);
    const report = JSON.parse(await readFile(join(root, 'f/report.json'), 'utf8'));
    const paths = report.gate.sourceArtifacts.map((a: { path: string }) => a.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        'control/facts-sam.json',
        'fixtures:manifest.jsonl',
        'fixtures:manifest-fix2.jsonl',
        SELECTION_ARTIFACT.path,
        'output:COMPLETED.json',
      ]),
    );
    expect(report.adapter.samEquivalentsSha256).toBe(sha256(equivalents));
    expect(report.adapter.categoryOverrides.sha256).toBe(sha256(stableJson(emptyOverrides())));
  });
  it('refuses the wrong COMPLETED pin and references into the final directory (S1, S7)', async () => {
    const { root, bundle } = await fixture();
    await expect(
      runCli(descriptorArgs(root, { ...bundle, completedSha256: sha256('x') })),
    ).rejects.toThrow('a09_completed_pin_mismatch');
    const args = descriptorArgs(root, bundle);
    // The final directory may sit inside the catalog alias, but no alias may be (inside) it.
    args[args.indexOf('--alias-catalog') + 1] = FINAL;
    await expect(runCli(args)).rejects.toThrow('a09_alias_final_dir');
    const inside = await fixture((records) => {
      records[0]!.receipts.a01 = ref('catalog', 'a09-20261026/final-v1/SUMMARY.json');
      finishRecord(records[0]!);
    });
    await expect(runCli(descriptorArgs(inside.root, inside.bundle))).rejects.toThrow(
      'a09_ref_in_final_dir',
    );
  });
});

describe('CV2-05a7b supplement through the CLI', () => {
  const both = () =>
    fixture(undefined, { base: supplementBaseRecords(), supplement: supplementRecords() });
  it('parses, verifies and describes the merged view; the dry-run reports the supplement', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { root, bundle, supplementBundle } = await both();
    const supp = supplementArgs(supplementBundle!);
    expect(
      await runCli([
        'a09-parse',
        '--root',
        root,
        '--final',
        FINAL,
        '--manifest-sha256',
        bundle.manifestSha256,
        '--completed-sha256',
        bundle.completedSha256,
        ...supp,
      ]),
    ).toBe(0);
    const printed = JSON.parse(String(info.mock.calls.at(-1)![0]));
    expect(printed).toMatchObject({
      records: 19,
      statuses: { accepted: 5, quarantined: 13, rejected: 1 },
      supplement: { replaced: expect.arrayContaining(['fixture-hob-ceramic-60']) },
    });
    expect(await runCli([...descriptorArgs(root, bundle), ...supp])).toBe(0);
    // Counts of the merged view, never the base SUMMARY.
    expect(JSON.parse(String(info.mock.calls.at(-1)![0]))).toMatchObject({
      mode: 'a09-descriptors',
      records: 19,
      statuses: { accepted: 5, quarantined: 13, rejected: 1 },
      supplement: { statuses: { accepted: 2, quarantined: 13 } },
    });
    const fixtures = (await readFile(join(root, 'out/a09-fixtures-descriptors.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(fixtures.find((row) => row.modelId === 'hob-ceramic-60').primary.path).toBe(
      'a09/catalog/a06/fixture-hob-ceramic-60/primary.glb',
    );
    const overrides = stableJson({
      schemaVersion: 1,
      revision: 'k1-synthetic',
      overrides: [
        { sourceId: 'basin-countertop-rect', categorySlug: 'lavabo', winner: 'a', reason: 'D3' },
      ],
    });
    await put(root, 'control/overrides-k1.json', overrides);
    await mkdir(join(root, 'h'));
    const opts = { overrides: 'overrides-k1.json', extra: supp };
    expect(await runDry(await dryRunArgs(root, bundle, 'h', opts), root, opts)).toBe(2);
    const report = JSON.parse(await readFile(join(root, 'h/report.json'), 'utf8'));
    expect(report.adapter.supplement).toMatchObject({
      manifestSha256: supplementBundle!.manifestSha256,
      statuses: { accepted: 2, quarantined: 13 },
    });
    const gate = (id: string) => report.gate.records.find((r: { id: string }) => r.id === id);
    expect(gate('renoda-fixture:hob-ceramic-60').reasons).toEqual([]);
    expect(gate('renoda-sam3d:basin-countertop-rect').reasons).toEqual([]);
  });
  it('fails closed on supplement pins, missing flags and overlapping directories', async () => {
    const { root, bundle, supplementBundle } = await both();
    await expect(
      runCli([
        ...descriptorArgs(root, bundle),
        ...supplementArgs({ ...supplementBundle!, completedSha256: sha256('x') }),
      ]),
    ).rejects.toThrow('a09_completed_pin_mismatch');
    const partial = supplementArgs(supplementBundle!).slice(0, 4);
    await expect(runCli([...descriptorArgs(root, bundle), ...partial])).rejects.toThrow(
      'missing_cli_flag',
    );
    const overlap = supplementArgs(supplementBundle!);
    overlap[1] = FINAL;
    await expect(runCli([...descriptorArgs(root, bundle), ...overlap])).rejects.toThrow(
      'a09_supplement_dir_overlap',
    );
    await writeFile(join(root, SUPPLEMENT, 'SUMMARY.json'), '{}');
    await expect(
      runCli([...descriptorArgs(root, bundle), ...supplementArgs(supplementBundle!)]),
    ).rejects.toThrow('hash_mismatch');
  });
});

describe('CV2-05f1b bulk additions through the CLI', () => {
  const ADDITIONS = `${ALIASES.catalog}/cv2-05f-20261028/additions-v1`;
  const SIBLINGS = `${ALIASES.catalog}/cv2-05f-20261028/control-v1/sibling_of_seeded.json`;
  const bulkOwn = (familyKey = 'sehpa|synthetic coffee table', categorySlug?: string) =>
    // B000000002 is the one ABO model of B's synthetic identity inputs that the base bundle lacks.
    bulkRecord('B000000002', {
      ext: [0.9, 0.45, 0.6],
      familyKey,
      ...(categorySlug ? { categorySlug } : {}),
    });
  /** The amended families file: the base families in which only the given ids moved to another (new) key. */
  const amended = (move: Record<string, string>) => {
    const families: Record<string, string[]> = {};
    for (const [key, ids] of Object.entries(ABO_FAMILIES)) {
      const rest = ids.filter((id) => !move[id]);
      if (rest.length) families[key] = rest;
    }
    for (const [id, key] of Object.entries(move)) (families[key] ??= []).push(id);
    return Buffer.from(JSON.stringify(families) + '\n');
  };
  const withFamilyFile = (args: string[], file: string) => {
    const copy = [...args];
    copy[copy.indexOf('--families') + 1] = file;
    return copy;
  };
  /** Base fixture + one bulk record written under its own directory, with merged facts (K5). */
  async function bulkTree(
    opts: {
      familyKey?: string;
      categorySlug?: string;
      extraInputs?: A09Record['sourceArtifacts'];
    } = {},
  ) {
    const tree = await fixture();
    const { root } = tree;
    const additions = [bulkOwn(opts.familyKey, opts.categorySlug)];
    const siblings = siblingBytes([]);
    const bundle = additionsBundle(additions, siblings, opts.extraInputs);
    for (const ref of a09ExpectedRefs(additions).values())
      await put(root, `${ALIASES[ref.root]}/${ref.path}`, fileBytes(ref.root, ref.path));
    for (const [name, bytes] of Object.entries(bundle.files))
      await put(root, `${ADDITIONS}/${name}`, Buffer.from(bytes));
    await put(root, `${ADDITIONS}/COMPLETED.json`, Buffer.from(bundle.completed));
    await put(root, SIBLINGS, siblings);
    const merged = [...tree.records, ...additions];
    const ordered = [...merged].sort((a, b) => (a.sourceId < b.sourceId ? -1 : 1));
    const descriptors = a09Descriptors(ordered, ALIASES);
    const facts = factsFor(merged);
    for (const [source, name] of [
      ['abo', 'facts-abo.json'],
      ['renoda-fixture', 'facts-fixtures.json'],
      ['renoda-sam3d', 'facts-sam.json'],
    ] as const)
      await put(
        root,
        `control/${name}`,
        JSON.stringify({
          schemaVersion: 1,
          inputArtifact: {
            path: `control/generated/a09-${source}-descriptors.jsonl`,
            sha256: sha256(descriptorJsonl(descriptors.filter((row) => row.source === source))),
            kind: 'source_list',
          },
          records: facts.filter((f) => f.source === source),
          descriptorErrors: [],
        }),
      );
    // The admissible revision 3 (basin dropped), as in the strict dry-run test.
    const base = SelectionSchema.parse(
      JSON.parse(await readFile(join(root, 'control/selection-r2.json'), 'utf8')),
    );
    const r3b = createSelectionRevision3({
      base,
      revision: 'r3-synthetic-basin',
      reason: 'owner 2026-10-26: A-09 final facts',
      changes: [
        { source: 'renoda-sam3d', modelId: 'basin-pedestal', change: 'drop', reason: 'A-02 fit' },
      ],
      sourceArtifacts: base.sourceArtifacts,
    });
    await put(root, 'control/selection-r3b.json', stableJson(r3b));
    const pins = pinsFor(bundle, 1, siblings);
    const additionsArgs = [
      '--additions',
      ADDITIONS,
      '--profile',
      'bulk-abo-1',
      '--additions-manifest-sha256',
      bundle.manifestSha256,
      '--additions-completed-sha256',
      bundle.completedSha256,
      '--additions-sibling-of-seeded',
      SIBLINGS,
    ];
    return { ...tree, additions, additionsBundle: bundle, pins, additionsArgs, r3b };
  }
  async function runBulkDry(
    argv: string[],
    root: string,
    bulkPins: BulkReviewedPins | undefined,
    opts: DryOpts = { selection: 'selection-r3b.json' },
  ) {
    const flags = new Map<string, string>();
    for (let i = 1; i < argv.length; i += 2) flags.set(argv[i]!, argv[i + 1]!);
    const take = (key: string, optional = false): string => {
      const value = flags.get(key);
      flags.delete(key);
      if (!value && !optional) throw new Error('missing_cli_flag');
      return value ?? '';
    };
    const base = resolve(take('--root'));
    return runA09Mode(
      'a09-dry-run',
      {
        root: base,
        take,
        finishFlags: () => {
          if (flags.size) throw new Error('unknown_cli_flags');
        },
        load: async (argument, kind = 'source_list', readCap = 32 * 1024 * 1024) => {
          const path = normalizedPath(base, argument);
          const bytes = await readUnderRoot(base, path, { hardReadCap: readCap });
          return { bytes, artifact: ArtifactSchema.parse({ path, sha256: sha256(bytes), kind }) };
        },
      },
      await reviewedPinsFor(root, opts),
      bulkPins,
    );
  }
  const SEL = { selection: 'selection-r3b.json' };
  /** The state before the CV2-05f2 pin commit: the compiled production pins are now set, so the unset behaviour is tested with this value. */
  const UNSET_PINS: BulkReviewedPins = {
    policySha256: null,
    candidatesSha256: null,
    siblingOfSeededSha256: null,
    additionsManifestSha256: null,
    candidateCount: null,
    selectionR4BulkSha256: null,
    selectionR4FamiliesSha256: null,
  };

  it('parses, describes and gates the additions under the bulk profile; strict records stay strict', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const t = await bulkTree();
    const { root, bundle } = t;
    // a09-parse / a09-descriptors go through runCli with the compiled production pins (set by the CV2-05f2 run): they do not match the synthetic bundle, so they fail closed.
    await expect(
      runCli([
        'a09-parse',
        '--root',
        root,
        '--final',
        FINAL,
        '--manifest-sha256',
        bundle.manifestSha256,
        '--completed-sha256',
        bundle.completedSha256,
        ...t.additionsArgs,
      ]),
    ).rejects.toThrow('additions_sibling_pin_mismatch');
    await mkdir(join(root, 'bulk'));
    const args = await dryRunArgs(root, bundle, 'bulk', { ...SEL, extra: t.additionsArgs });
    expect(await runBulkDry(args, root, t.pins)).toBe(0);
    const report = JSON.parse(await readFile(join(root, 'bulk/report.json'), 'utf8'));
    expect(report.adapter.bulk).toMatchObject({
      profile: 'bulk-abo-1',
      policySha256: BULK_POLICY_SHA,
      candidatesSha256: BULK_CANDIDATES_SHA,
      numericGateOnly: { records: 1, appearance: 'not_reviewed' },
    });
    expect(report.gate.evidencePolicy.bulkProfile).toMatchObject({ records: 1 });
    const gate = (id: string) => report.gate.records.find((r: { id: string }) => r.id === id);
    expect(gate('abo:B000000002')).toMatchObject({ admitted: true, reasons: [] });
    expect(gate('abo:B000000001')).toMatchObject({ admitted: true, reasons: [] });
    expect(gate('renoda-sam3d:basin-pedestal')).toMatchObject({ admitted: false });
    expect(JSON.parse(String(info.mock.calls.at(-1)![0]))).toMatchObject({
      profile: 'bulk-abo-1',
      bulkRecords: 1,
      seedAdmissible: true,
    });
    // The merged descriptors include the additions (the inspector must measure them too).
    expect(await runBulkDescriptors(root, bundle, t.additionsArgs, t.pins)).toBe(0);
    const abo = (await readFile(join(root, 'out/a09-abo-descriptors.jsonl'), 'utf8'))
      .trim()
      .split('\n');
    expect(abo).toHaveLength(2);
  });
  async function runBulkDescriptors(
    root: string,
    pins: Pins,
    extra: string[],
    bulkPins: BulkReviewedPins,
  ) {
    const argv = [...descriptorArgs(root, pins), ...extra];
    const flags = new Map<string, string>();
    for (let i = 1; i < argv.length; i += 2) flags.set(argv[i]!, argv[i + 1]!);
    const take = (key: string, optional = false): string => {
      const value = flags.get(key);
      flags.delete(key);
      if (!value && !optional) throw new Error('missing_cli_flag');
      return value ?? '';
    };
    const base = resolve(take('--root'));
    return runA09Mode(
      'a09-descriptors',
      {
        root: base,
        take,
        finishFlags: () => {
          if (flags.size) throw new Error('unknown_cli_flags');
        },
        load: async () => {
          throw new Error('unused');
        },
      },
      A09_REVIEWED_PINS,
      bulkPins,
    );
  }
  it('gates a run with a reviewed family detachment (amended --families) and a reviewed public name', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const detachedKey = 'kanepe|synthetic detached table';
    const familiesBytes = amended({ B000000002: detachedKey });
    const namesBytes = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        revision: 'synthetic',
        overrides: [
          {
            sourceId: 'abo-B000000002',
            publicName: 'Synthetic Detached Sofa, Charcoal',
            reason: 'owner 2026-10-30',
          },
        ],
      }),
    );
    const t = await bulkTree({
      familyKey: detachedKey,
      extraInputs: [
        {
          root: 'catalog',
          path: 'cv2-05f/control-v1/abo-families-amended.json',
          sha256: sha256(familiesBytes),
          bytes: familiesBytes.length,
          kind: BULK_FAMILIES_INPUT_KIND,
        },
      ],
    });
    const { root, additionsBundle: bundle } = t;
    await put(root, 'control/families-amended.json', familiesBytes);
    await put(root, 'control/public-name-overrides.json', namesBytes);
    const pins = pinsFor(bundle, 1, siblingBytes([]), {
      familiesSha256: sha256(familiesBytes),
      publicNameOverridesSha256: sha256(namesBytes),
    });
    const namesArgs = [
      '--public-name-overrides',
      'control/public-name-overrides.json',
      '--public-name-overrides-sha256',
      sha256(namesBytes),
    ];
    const withFamilies = (args: string[], file: string) => {
      const copy = [...args];
      copy[copy.indexOf('--families') + 1] = file;
      return copy;
    };
    const base = await dryRunArgs(root, t.bundle, 'bulk', {
      ...SEL,
      extra: [...t.additionsArgs, ...namesArgs],
    });
    // the amended file and the name file: admitted, the manifest carries the new family and the reviewed name, the source title is untouched
    await mkdir(join(root, 'bulk'));
    expect(await runBulkDry(withFamilies(base, 'control/families-amended.json'), root, pins)).toBe(
      0,
    );
    const manifests = JSON.parse(await readFile(join(root, 'bulk/manifests.json'), 'utf8')) as {
      records: Record<string, unknown>[];
    }[];
    const rec = manifests.flatMap((m) => m.records).find((r) => r.modelId === 'B000000002')!;
    expect(rec).toMatchObject({
      publicName: 'Synthetic Detached Sofa, Charcoal',
      publicNameOverride: 'Synthetic Detached Sofa, Charcoal',
    });
    expect(rec.privateSourceName).not.toContain('Detached Sofa');
    const registry = createAboRegistry(JSON.parse(familiesBytes.toString()), 'r', {
      path: 'x',
      sha256: sha256('x'),
    });
    expect(registry.families.map((f) => f.originalKey)).toContain(detachedKey);
    const report = JSON.parse(await readFile(join(root, 'bulk/report.json'), 'utf8'));
    expect(
      report.gate.records.find((r: { id: string }) => r.id === 'abo:B000000002'),
    ).toMatchObject({ admitted: true });
    // the ORIGINAL families file cannot be used with the amended bundle, and the amended one not without the pin
    await expect(
      runBulkDry(withFamilies(base, 'control/families.json'), root, pins),
    ).rejects.toThrow('a09_input_pin_mismatch');
    await expect(
      runBulkDry(withFamilies(base, 'control/families-amended.json'), root, {
        ...pins,
        familiesSha256: null,
      }),
    ).rejects.toThrow('additions_families_unexpected');
    // name flags: missing, wrong sha, unpinned
    const noNames = await dryRunArgs(root, t.bundle, 'bulk', { ...SEL, extra: t.additionsArgs });
    await expect(
      runBulkDry(withFamilies(noNames, 'control/families-amended.json'), root, pins),
    ).rejects.toThrow('public_name_overrides_missing');
    const wrong = [...base];
    wrong[wrong.indexOf('--public-name-overrides-sha256') + 1] = sha256('x');
    await expect(
      runBulkDry(withFamilies(wrong, 'control/families-amended.json'), root, pins),
    ).rejects.toThrow('public_name_overrides_pin_mismatch');
    await expect(
      runBulkDry(withFamilies(base, 'control/families-amended.json'), root, {
        ...pins,
        publicNameOverridesSha256: null,
      }),
    ).rejects.toThrow('public_name_overrides_pin_mismatch');
    // an amendment that moves a base (seed) record is refused even when its file is the pinned one
    const touching = amended({ B000000001: 'kanepe|moved seed', B000000002: detachedKey });
    await put(root, 'control/families-touching.json', touching);
    const touchingBundle = await bulkTree({
      familyKey: detachedKey,
      extraInputs: [
        {
          root: 'catalog',
          path: 'cv2-05f/control-v1/abo-families-amended.json',
          sha256: sha256(touching),
          bytes: touching.length,
          kind: BULK_FAMILIES_INPUT_KIND,
        },
      ],
    });
    await put(touchingBundle.root, 'control/families-touching.json', touching);
    await put(touchingBundle.root, 'control/public-name-overrides.json', namesBytes);
    await mkdir(join(touchingBundle.root, 'bulk'));
    const tArgs = withFamilies(
      await dryRunArgs(touchingBundle.root, touchingBundle.bundle, 'bulk', {
        ...SEL,
        extra: [...touchingBundle.additionsArgs, ...namesArgs],
      }),
      'control/families-touching.json',
    );
    await expect(
      runBulkDry(
        tArgs,
        touchingBundle.root,
        pinsFor(touchingBundle.additionsBundle, 1, siblingBytes([]), {
          familiesSha256: sha256(touching),
          publicNameOverridesSha256: sha256(namesBytes),
        }),
      ),
    ).rejects.toThrow('families_amendment_touches_base');
  });
  it('reviews bulk category corrections through a list of its own, pinned apart from the K1 list', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const listBytes = (ids: string[]) =>
      Buffer.from(
        JSON.stringify({
          schemaVersion: 1,
          revision: 'bulk-synthetic',
          overrides: ids.map((sourceId) => ({
            sourceId,
            categorySlug: 'kanepe',
            winner: 'a',
            reason: 'test: owner-reviewed correction',
          })),
        }),
      );
    const own = listBytes(['abo-B000000002']);
    const t = await bulkTree({ categorySlug: 'kanepe' });
    const { root, additionsBundle: bundle } = t;
    await put(root, 'control/overrides-bulk.json', own);
    const flags = (bytes: Buffer, file = 'control/overrides-bulk.json') => [
      '--category-overrides-bulk',
      file,
      '--category-overrides-bulk-sha256',
      sha256(bytes),
    ];
    let run = 0;
    const args = async (extra: string[]) => {
      const out = `bulk${run++}`;
      await mkdir(join(root, out));
      return dryRunArgs(root, t.bundle, out, { ...SEL, extra: [...t.additionsArgs, ...extra] });
    };
    const reportOf = async (n: number) =>
      JSON.parse(await readFile(join(root, `bulk${n}/report.json`), 'utf8'));
    const gateOf = async (id: string, n: number) => {
      const report = await reportOf(n);
      return report.gate.records.find((r: { id: string }) => r.id === id);
    };
    // with the pinned list: admitted in its corrected category, the seed is untouched
    const pins = pinsFor(bundle, 1, siblingBytes([]), { categoryOverridesBulkSha256: sha256(own) });
    expect(await runBulkDry(await args(flags(own)), root, pins)).toBe(0);
    expect(await gateOf('abo:B000000002', 0)).toMatchObject({ admitted: true, reasons: [] });
    // no pin and no list: the correction is unreviewed, the record is blocked, the seed is still admissible
    const noPin = pinsFor(bundle, 1, siblingBytes([]));
    expect(await runBulkDry(await args([]), root, noPin)).toBe(0);
    const blocked = await gateOf('abo:B000000002', 1);
    expect(blocked.admitted).toBe(false);
    const report = await reportOf(1);
    expect(
      report.adapter.records.find((r: { id: string }) => r.id === 'abo:B000000002').blockers,
    ).toContain('category_override_unreviewed');
    // pinned but not given, wrong sha, given without a pin
    await expect(runBulkDry(await args([]), root, pins)).rejects.toThrow(
      'category_overrides_bulk_missing',
    );
    await expect(
      runBulkDry(
        await args(flags(listBytes(['abo-B000000009']), 'control/overrides-bulk.json')),
        root,
        pins,
      ),
    ).rejects.toThrow('category_overrides_bulk_pin_mismatch');
    await expect(runBulkDry(await args(flags(own)), root, noPin)).rejects.toThrow(
      'category_overrides_bulk_pin_mismatch',
    );
    // a row that names a base (seed) record is refused although its list is the pinned one
    const bad = listBytes(['abo-B000000002', 'abo-B000000001']);
    await put(root, 'control/overrides-bulk-bad.json', bad);
    const badPins = pinsFor(bundle, 1, siblingBytes([]), {
      categoryOverridesBulkSha256: sha256(bad),
    });
    await expect(
      runBulkDry(await args(flags(bad, 'control/overrides-bulk-bad.json')), root, badPins),
    ).rejects.toThrow('category_override_bulk_not_bulk');
  });
  it('requires --profile bulk-abo-1 with --additions and forbids it without', async () => {
    const t = await bulkTree();
    const run = async (extra: string[]) => {
      await rm(join(t.root, 'p'), { recursive: true, force: true });
      await mkdir(join(t.root, 'p'));
      return runBulkDry(await dryRunArgs(t.root, t.bundle, 'p', { ...SEL, extra }), t.root, t.pins);
    };
    await expect(run(without(t.additionsArgs, '--profile'))).rejects.toThrow('profile_required');
    const profileIndex = t.additionsArgs.indexOf('--profile') + 1;
    for (const bad of ['strict', 'bulk', 'Bulk-ABO-1', 'bulk-abo-2']) {
      const argv = [...t.additionsArgs];
      argv[profileIndex] = bad;
      await expect(run(argv), bad).rejects.toThrow('gate_profile_unknown');
    }
    await expect(run(['--profile', 'bulk-abo-1'])).rejects.toThrow('profile_requires_additions');
    await expect(run(['--profile', 'other'])).rejects.toThrow('gate_profile_unknown');
    for (const flag of [
      '--additions-manifest-sha256',
      '--additions-completed-sha256',
      '--additions-sibling-of-seeded',
    ])
      await expect(run(without(t.additionsArgs, flag)), flag).rejects.toThrow('missing_cli_flag');
  });
  it('fails closed on unset or wrong pins, a wrong bundle pin and overlapping directories', async () => {
    const t = await bulkTree();
    const dry = async (extra: string[], pins: BulkReviewedPins | undefined) => {
      await rm(join(t.root, 'q'), { recursive: true, force: true });
      await mkdir(join(t.root, 'q'));
      return runBulkDry(await dryRunArgs(t.root, t.bundle, 'q', { ...SEL, extra }), t.root, pins);
    };
    await expect(dry(t.additionsArgs, UNSET_PINS)).rejects.toThrow('bulk_pins_unset');
    await expect(dry(t.additionsArgs, { ...t.pins, policySha256: sha256('x') })).rejects.toThrow(
      'additions_policy_pin_mismatch',
    );
    await expect(dry(t.additionsArgs, { ...t.pins, candidateCount: 2 })).rejects.toThrow(
      'additions_count_mismatch',
    );
    // CV2-05f3-0a: the widened role table is pinned by its raw bytes; another `--roles` file, or no pin at all, is refused.
    for (const bulkRolesSha256 of [sha256('another role table'), null, undefined])
      await expect(
        dry(t.additionsArgs, { ...t.pins, bulkRolesSha256 }),
        String(bulkRolesSha256),
      ).rejects.toThrow('bulk_roles_pin_mismatch');
    const wrong = [...t.additionsArgs];
    wrong[wrong.indexOf('--additions-manifest-sha256') + 1] = sha256('not the pin');
    await expect(dry(wrong, t.pins)).rejects.toThrow('a09_manifest_pin_mismatch');
    const overlap = [...t.additionsArgs];
    overlap[1] = FINAL;
    await expect(dry(overlap, t.pins)).rejects.toThrow('a09_additions_dir_overlap');
    await writeFile(join(t.root, ADDITIONS, 'SUMMARY.json'), '{}');
    await expect(dry(t.additionsArgs, t.pins)).rejects.toThrow('hash_mismatch');
  });
  it('runs the frozen revision-4 selection and families file (run 2) and refuses mismatches', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    // CV2-05f3-0c: both runs use the amended families file (a reviewed detachment); run 2 is bound to the run-1 report that names it.
    const detachedKey = 'sehpa|synthetic detached coffee table';
    const familiesBytes = amended({ B000000002: detachedKey });
    const t = await bulkTree({
      familyKey: detachedKey,
      extraInputs: [
        {
          root: 'catalog',
          path: 'cv2-05f/control-v1/abo-families-amended.json',
          sha256: sha256(familiesBytes),
          bytes: familiesBytes.length,
          kind: BULK_FAMILIES_INPUT_KIND,
        },
      ],
    });
    const { root } = t;
    await put(root, 'control/families-amended.json', familiesBytes);
    const amendedPins = pinsFor(t.additionsBundle, 1, siblingBytes([]), {
      familiesSha256: sha256(familiesBytes),
    });
    const runArgs = async (out: string, extra: string[]) =>
      withFamilyFile(
        await dryRunArgs(root, t.bundle, out, { ...SEL, extra }),
        'control/families-amended.json',
      );
    await mkdir(join(root, 'run1'));
    expect(await runBulkDry(await runArgs('run1', t.additionsArgs), root, amendedPins)).toBe(0);
    // Run 1's report is padded above the 32 MiB cap of ordinary reads (F1): the real one is about 30 MB
    // at 7.3k synthetic records and grows with real records, so it must be read with the large cap.
    const run1Real = JSON.parse(await readFile(join(root, 'run1/report.json'), 'utf8'));
    const padded = (extra: object = {}) =>
      Buffer.from(JSON.stringify({ ...run1Real, ...extra, padding: 'x'.repeat(33 * 1024 * 1024) }));
    const run1Report = padded();
    await put(root, 'run1/report-large.json', run1Report);
    expect(run1Report.length).toBeGreaterThan(32 * 1024 * 1024);
    const r3Sha = await fileSha(root, 'selection-r3b.json');
    const r4 = {
      schemaVersion: 1,
      revision: 'r4-synthetic',
      sourceArtifacts: [{ path: 'control/selection-r3b.json', sha256: r3Sha, kind: 'selection' }],
      records: [...t.r3b.records, { source: 'abo', modelId: 'B000000002' }].sort((a, b) =>
        `${a.source}:${a.modelId}` < `${b.source}:${b.modelId}` ? -1 : 1,
      ),
    };
    const registry = createAboRegistry(JSON.parse(familiesBytes.toString()), 'r', {
      path: 'x',
      sha256: sha256('x'),
    });
    const key = (id: string) => registry.families.find((f) => f.members.includes(id))!.familyKey;
    const families = {
      schemaVersion: 1,
      revision: 'r4-families-synthetic',
      rule: {
        text: 'anchor = (admitted desc, no front flag/information first, distinct images desc, triangles desc within limits, id asc)',
      },
      derivation: {
        dryRunReportSha256: sha256(run1Report),
        candidatesSha256: BULK_CANDIDATES_SHA,
        familiesSha256: sha256(familiesBytes),
      },
      families: [
        {
          productKey: key('B000000001'),
          anchor: 'abo:model:B000000001',
          members: ['abo:model:B000000001'],
        },
        {
          productKey: key('B000000002'),
          anchor: 'abo:model:B000000002',
          members: ['abo:model:B000000002'],
        },
      ].sort((a, b) => (a.productKey < b.productKey ? -1 : 1)),
      staged: [],
    };
    await put(root, 'control/selection-r4-bulk.json', stableJson(r4));
    await put(root, 'control/selection-r4-families.json', stableJson(families));
    const pins4: BulkReviewedPins = {
      ...amendedPins,
      selectionR4BulkSha256: await fileSha(root, 'selection-r4-bulk.json'),
      selectionR4FamiliesSha256: await fileSha(root, 'selection-r4-families.json'),
    };
    const r4Args = [
      '--selection-r4',
      'control/selection-r4-bulk.json',
      '--selection-r4-sha256',
      pins4.selectionR4BulkSha256!,
      '--selection-r4-families',
      'control/selection-r4-families.json',
      '--selection-r4-families-sha256',
      pins4.selectionR4FamiliesSha256!,
      '--dry-run-report',
      'run1/report-large.json',
    ];
    await mkdir(join(root, 'run2'));
    const args2 = await runArgs('run2', [...t.additionsArgs, ...r4Args]);
    expect(await runBulkDry(args2, root, pins4)).toBe(0);
    const report2 = JSON.parse(await readFile(join(root, 'run2/report.json'), 'utf8'));
    expect(report2.gate.selectedCount).toBe(t.r3b.records.length + 1);
    expect(report2.gate.seedAdmissible).toBe(true);
    expect(report2.selectionR4).toMatchObject({ families: 2, staged: 0 });
    // The 267-style strict records are byte-identical between run 1 and run 2.
    const report1 = run1Real;
    for (const id of ['abo:B000000001', 'renoda-fixture:panel-radiator-600'])
      expect(report2.gate.records.find((r: { id: string }) => r.id === id)).toEqual(
        report1.gate.records.find((r: { id: string }) => r.id === id),
      );
    const rerun = async (flags: string[], pins: BulkReviewedPins, out: string) => {
      await mkdir(join(root, out));
      return runBulkDry(await runArgs(out, flags), root, pins);
    };
    // Pins, flags and consistency all fail closed.
    await expect(rerun([...t.additionsArgs, ...r4Args], amendedPins, 'f1')).rejects.toThrow(
      'selection_r4_pin_mismatch',
    );
    await expect(
      rerun(
        [...t.additionsArgs, ...r4Args],
        { ...pins4, selectionR4FamiliesSha256: sha256('x') },
        'f2',
      ),
    ).rejects.toThrow('selection_r4_families_pin_mismatch');
    await expect(rerun([...t.additionsArgs, ...r4Args.slice(0, 4)], pins4, 'f3')).rejects.toThrow(
      'selection_r4_flags_invalid',
    );
    await expect(rerun(r4Args, pins4, 'f4')).rejects.toThrow('selection_r4_flags_invalid');
    // A report of another bundle (different additions manifest) is refused by content (F10).
    await put(
      root,
      'run1/report-other.json',
      padded({
        adapter: {
          ...run1Real.adapter,
          bulk: { ...run1Real.adapter.bulk, manifestSha256: sha256('other') },
        },
      }),
    );
    const otherReport = [...r4Args];
    otherReport[otherReport.length - 1] = 'run1/report-other.json';
    await expect(rerun([...t.additionsArgs, ...otherReport], pins4, 'f6')).rejects.toThrow(
      'selection_r4_report_mismatch',
    );
    // CV2-05f3-0c: a run-1 report made without the amended families (no field) or with another file is refused, whatever else it says.
    const noFamilies = JSON.parse(JSON.stringify(run1Real));
    delete noFamilies.adapter.bulk.familiesSha256;
    await put(root, 'run1/report-nofamilies.json', padded({ adapter: noFamilies.adapter }));
    const originalFamilies = {
      adapter: {
        ...run1Real.adapter,
        bulk: { ...run1Real.adapter.bulk, familiesSha256: sha256('original families') },
      },
    };
    await put(root, 'run1/report-original.json', padded(originalFamilies));
    for (const [name, out] of [
      ['run1/report-nofamilies.json', 'f7'],
      ['run1/report-original.json', 'f8'],
    ] as const) {
      const flagsOf = [...r4Args];
      flagsOf[flagsOf.length - 1] = name;
      await expect(rerun([...t.additionsArgs, ...flagsOf], pins4, out), name).rejects.toThrow(
        'selection_r4_families_source_mismatch',
      );
    }
    const staleReport = [...r4Args];
    staleReport[staleReport.length - 1] = 'run2/report.json';
    await expect(rerun([...t.additionsArgs, ...staleReport], pins4, 'f5')).rejects.toThrow(
      'selection_r4_derivation_mismatch',
    );
  }, 60_000); // CLI subprocess-heavy; the 5 s default timed out on the shared self-hosted runner
  it('CV2-05f2d F4: run 2 cites the r3 file at the path the freeze derived from run 1; the same bytes elsewhere fail closed', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const detachedKey = 'sehpa|synthetic detached coffee table';
    const familiesBytes = amended({ B000000002: detachedKey });
    const namesBytes = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        revision: 'synthetic',
        overrides: [
          { sourceId: 'abo-B000000002', publicName: 'Synthetic Detached Table', reason: 'owner' },
        ],
      }),
    );
    const listBytes = Buffer.from(
      JSON.stringify({ schemaVersion: 1, revision: 'bulk-synthetic', overrides: [] }),
    );
    const t = await bulkTree({
      familyKey: detachedKey,
      extraInputs: [
        {
          root: 'catalog',
          path: 'cv2-05f/control-v1/abo-families-amended.json',
          sha256: sha256(familiesBytes),
          bytes: familiesBytes.length,
          kind: BULK_FAMILIES_INPUT_KIND,
        },
      ],
    });
    const { root } = t;
    await put(root, 'control/families-amended.json', familiesBytes);
    await put(root, 'control/public-name-overrides.json', namesBytes);
    await put(root, 'control/overrides-bulk.json', listBytes);
    const pins1: BulkReviewedPins = pinsFor(t.additionsBundle, 1, siblingBytes([]), {
      familiesSha256: sha256(familiesBytes),
      publicNameOverridesSha256: sha256(namesBytes),
      categoryOverridesBulkSha256: sha256(listBytes),
    });
    const commonFlags = [
      ...t.additionsArgs,
      '--public-name-overrides',
      'control/public-name-overrides.json',
      '--public-name-overrides-sha256',
      sha256(namesBytes),
      '--category-overrides-bulk',
      'control/overrides-bulk.json',
      '--category-overrides-bulk-sha256',
      sha256(listBytes),
    ];
    const argsFor = async (out: string, extra: string[], selection = 'selection-r3b.json') => {
      await mkdir(join(root, out));
      return withFamilyFile(
        await dryRunArgs(root, t.bundle, out, { selection, extra }),
        'control/families-amended.json',
      );
    };
    // Run 1b: selection r3, the fixed freeze revision.
    const run1Args = await argsFor('run1', commonFlags);
    run1Args[run1Args.indexOf('--revision') + 1] = 'a09-bulk-r4-run1b';
    expect(await runBulkDry(run1Args, root, pins1)).toBe(0);
    const read = (path: string) => readFile(join(root, path));
    const [report, manifests, registry] = await Promise.all([
      read('run1/report.json'),
      read('run1/manifests.json'),
      read('run1/registry.json'),
    ]);
    const run1 = JSON.parse(report.toString());
    const r3Sha = await fileSha(root, 'selection-r3b.json');
    const freezePins: R4FreezePins = {
      base: {
        manifestSha256: run1.adapter.manifestSha256,
        completedSha256: run1.adapter.completedSha256,
        samEquivalentsSha256: run1.adapter.samEquivalentsSha256,
        supplement: null,
      },
      selectionR3Sha256: r3Sha,
      categoryOverridesSha256: run1.adapter.categoryOverrides.sha256,
      bulk: pins1,
      bulkCompletedSha256: run1.adapter.bulk.completedSha256,
    };
    const frozen = deriveR4Freeze(
      { report, manifests, registry, siblingOfSeeded: siblingBytes([]) },
      freezePins,
      {
        r3: t.r3b,
        r3FileSha256: r3Sha,
        roles: ROLES,
        leaves: Object.keys(ROLES),
      } as unknown as BulkReviewedData,
    );
    // The derived path is the one run 1 loaded the r3 file from, and run 2 reads the cited path under --root.
    expect(frozen.r3Path).toBe('control/selection-r3b.json');
    await put(root, 'control/selection-r4-bulk.json', frozen.bulkBytes);
    await put(root, 'control/selection-r4-families.json', frozen.familiesBytes);
    await put(root, 'run1/report-r4.json', report);
    const pins4: BulkReviewedPins = {
      ...pins1,
      selectionR4BulkSha256: frozen.bulkSha256,
      selectionR4FamiliesSha256: frozen.familiesSha256,
    };
    const r4Flags = [
      '--selection-r4',
      'control/selection-r4-bulk.json',
      '--selection-r4-sha256',
      frozen.bulkSha256,
      '--selection-r4-families',
      'control/selection-r4-families.json',
      '--selection-r4-families-sha256',
      frozen.familiesSha256,
      '--dry-run-report',
      'run1/report-r4.json',
    ];
    const run2 = async (out: string, selection: string) => {
      const args = await argsFor(out, [...commonFlags, ...r4Flags], selection);
      args[args.indexOf('--revision') + 1] = 'a09-bulk-r4-run2';
      return runBulkDry(args, root, pins4, { selection });
    };
    expect(await run2('run2', 'selection-r3b.json')).toBe(0);
    const gate2 = JSON.parse(await readFile(join(root, 'run2/report.json'), 'utf8')).gate;
    expect(gate2.selectionSha256).toBe(frozen.bulkSha256);
    expect(gate2.selectedCount).toBe(t.r3b.records.length + frozen.derivation.newAnchors.length);
    // The real run pair differs by exactly the allowed difference (F1): the same check the acceptance runs on the server output.
    const runBytes = async (dir: string) => ({
      report: await read(`${dir}/report.json`),
      manifests: await read(`${dir}/manifests.json`),
      registry: await read(`${dir}/registry.json`),
    });
    const [real1, real2] = [await runBytes('run1'), await runBytes('run2')];
    expect(frozen.derivation.newAnchors.length).toBeGreaterThan(0);
    expect(
      diffRun1bRun2(real1, real2, {
        leaves: Object.keys(ROLES),
        newAnchors: frozen.derivation.newAnchors,
        extra: {
          bulk: { sha256: frozen.bulkSha256, path: 'control/selection-r4-bulk.json' },
          families: { sha256: frozen.familiesSha256, path: 'control/selection-r4-families.json' },
          dryRunReport: { sha256: sha256(report), path: 'run1/report-r4.json' },
        },
      }),
    ).toMatchObject({ newAnchors: frozen.derivation.newAnchors.length });
    expect(checkAdmissionEquality(real1.report, real2.report).records).toBe(gate2.totalRecords);
    // The same r3 bytes only at another path: the cited path is gone, so run 2 stops (fails closed).
    await put(
      root,
      'control/elsewhere/selection-r3b.json',
      await read('control/selection-r3b.json'),
    );
    await rm(join(root, 'control/selection-r3b.json'));
    await expect(run2('run2-elsewhere', 'elsewhere/selection-r3b.json')).rejects.toThrow(
      'file_missing',
    );
  });
  it('checks the pins before reading anything and rejects a partial pin set', async () => {
    const t = await bulkTree();
    const missingDir = [...t.additionsArgs];
    missingDir[1] = `${ALIASES.catalog}/does-not-exist`;
    await mkdir(join(t.root, 'e'));
    const args = await dryRunArgs(t.root, t.bundle, 'e', { ...SEL, extra: missingDir });
    // Unset pins fail before the (missing) bundle directory is even listed.
    await expect(runBulkDry(args, t.root, UNSET_PINS)).rejects.toThrow('bulk_pins_unset');
    await rm(join(t.root, 'e'), { recursive: true });
    await mkdir(join(t.root, 'e'));
    await expect(runBulkDry(args, t.root, { ...t.pins, candidateCount: null })).rejects.toThrow(
      'bulk_pins_invalid',
    );
  });
});
