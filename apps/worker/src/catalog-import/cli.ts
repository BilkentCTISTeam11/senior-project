import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertStageBoundToMetadata,
  loadSeedMetadata,
  planSeedImport,
  planSourceOf,
  verifySeedInputs,
  type LoadedSeedMetadata,
  type PlanInput,
  type SeedDataBytes,
  type SeedImportPins,
  type SeedObject,
  type VerifiedSeedInputs,
} from '@keyif/catalog-manifest/seed-import';
import {
  openingSetOf,
  verifyOpeningDelta,
  type OpeningDeltaFamily,
  type OpeningDeltaPins,
  type OpeningSet,
} from '@keyif/catalog-manifest/opening-delta';
import { apply, type StagedRecord } from './apply.js';
import { runAttach } from './attach-cli.js';
import type { AttachDeps } from './attach-inputs.js';
import { runBulk } from './bulk-cli.js';
import type { BulkDeps } from './bulk-set.js';
import { runObject, type ObjectDeps } from './object-cli.js';
import { runSlugRefold } from './slug-refold-cli.js';
import { runSurface, type SurfaceDeps } from './surface-cli.js';
import {
  openBundle,
  parseSidecar,
  readMember,
  TAR_NAME,
  verifyBundle,
  type Bundle,
} from './bundle.js';
import { readRegular } from './fsutil.js';
import { demoCleanup } from './demo-cleanup.js';
import { localSeed } from './local-seed.js';
import { createHttpSource, type MirrorSource } from './mirror.js';
import { assertRehearsalInvocation, resolveProfile } from './profile.js';
import { publicVerifier } from './public-http.js';
import { buildReport } from './report.js';
import { assertPurgePreconditions, changeStatus, purgeObjects, rollback } from './rollback.js';
import { selfCheck, smoke } from './smoke.js';
import { requireVendorFreePlan, scopeOfSource, snapshot } from './snapshot.js';
import { derivedMobileOf, generateMetadata, loadStage, recheckStage, runStage } from './stage.js';
import { connectStore, connectTarget } from './target.js';
import { probeConditionalPut, uploadObjects, type ConditionalMode } from './upload.js';

/** Code-level seams for tests (never reachable from argv): the metadata and the mirror source. */
export interface CliDeps extends AttachDeps, BulkDeps, SurfaceDeps, ObjectDeps {
  metadata?: LoadedSeedMetadata;
  mirrorSource?: MirrorSource;
  /** Synthetic pins and embedded data for synthetic bundles (the CLI itself always uses the reviewed pins). */
  pins?: SeedImportPins;
  data?: SeedDataBytes;
  /** Committed metadata bytes for the stage binding (default: the embedded file). */
  committedMetadata?: string | null;
  /** Committed height-map bytes for the same binding (default: the embedded file). */
  committedHeightMaps?: string | null;
  /** CV2-16d1: synthetic pins for the opening delta (the CLI itself always uses the set's reviewed pins: `OPENING_SET_PINS`). */
  openingPins?: OpeningDeltaPins;
}

const MODES = [
  'verify',
  'stage',
  'generate',
  // CV2-16b1a: `render --kind surface` only (verify-only thumbnail re-render).
  'render',
  // CV2-16c1: `freeze --kind object` only (Mac: the generator output becomes the frozen set).
  'freeze',
  'snapshot',
  'plan',
  'upload',
  'apply',
  'report',
  'local-seed',
  'probe',
  'cleanup-demo-objects',
  'rollback',
  'deactivate',
  'reactivate',
  // CV2-17: `revert --kind slug-refold` only.
  'revert',
];
const BOOLEAN_FLAGS = new Set([
  '--yes',
  '--purge-objects',
  '--self-check',
  '--smoke',
  '--hidden',
  '--freeze',
]);

function parseFlags(args: string[]) {
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!;
    if (!key.startsWith('--') || flags.has(key)) throw new Error('invalid_arguments');
    if (BOOLEAN_FLAGS.has(key)) flags.set(key, '1');
    // `--wave` is the whole-wave switch of `--kind bulk` (no value) and the sub-wave selector of `--kind attach` (`seeded|new`).
    else if (key === '--wave' && (args[i + 1] === undefined || args[i + 1]!.startsWith('--')))
      flags.set(key, '1');
    else {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error('invalid_arguments');
      flags.set(key, value);
    }
  }
  return flags;
}

/** `--scratch DIR`: `in/` (manifests, registry, report), `bundle/seed-export.tar`, `out/` (stage). */
async function loadVerified(scratch: string, deps: CliDeps): Promise<VerifiedSeedInputs> {
  const raw = await Promise.all(
    ['manifests', 'registry', 'report'].map((n) => readRegular(join(scratch, 'in', `${n}.json`))),
  );
  return verifySeedInputs(
    { manifests: raw[0]!, registry: raw[1]!, report: raw[2]! },
    deps.pins,
    deps.data,
  );
}
async function loadBundle(scratch: string): Promise<Bundle> {
  const bundle = await openBundle(join(scratch, 'bundle', TAR_NAME));
  // The export tool always writes the sidecar; its absence is an error, not a pass (review m2).
  const sidecar = await readRegular(join(scratch, 'bundle', `${TAR_NAME}.sha256`), 4096).then(
    (b) => parseSidecar(b.toString('utf8')),
    () => {
      throw new Error('bundle_sidecar_missing');
    },
  );
  if (sidecar !== bundle.tarSha256) throw new Error('bundle_sidecar_mismatch');
  return bundle;
}
const requireScratch = (flags: Map<string, string>) => {
  const scratch = flags.get('--scratch');
  if (!scratch || !scratch.startsWith('/')) throw new Error('scratch_required');
  return scratch;
};

interface PlanSources {
  plan: PlanInput;
  staged: Record<string, StagedRecord> | undefined;
  /** CV2-16g1a: the delta's reviewed product copy and size families (absent on every other kind). */
  descriptions?: Readonly<Record<string, string>>;
  families?: readonly OpeningDeltaFamily[];
  bytesOf: (object: SeedObject) => Promise<Buffer>;
}
/**
 * CV2-16d1: the opening seed delta. `--delta-dir DIR` holds the frozen files (`openings-manifest.json`, `openings-selection.json`,
 * `openings-freeze-report.json`, the set's sources file (`opening-sources-g1a.json` / `opening-sources-g3a.json`), `fix-openings-receipts.json`)
 * and `objects/<sha256>` for the set's objects (g1a 60, g3a 132; `--set g1a|g3a`, default g1a). Everything is verified by `verifyOpeningDelta` against `OPENING_DELTA_PINS` (fail closed while a pin slot is unfilled);
 * no shared seed pin is read or edited.
 */
/** CV2-16g3a: the registered set of `--set` (default g1a); an unknown name is `invalid_arguments`. */
function deltaSetOf(flags: Map<string, string>): OpeningSet {
  try {
    return openingSetOf(flags.get('--set'));
  } catch {
    throw new Error('invalid_arguments');
  }
}
async function loadOpeningDelta(flags: Map<string, string>, deps: CliDeps) {
  const set = deltaSetOf(flags);
  const dir = flags.get('--delta-dir');
  if (!dir || !dir.startsWith('/')) throw new Error('scratch_required');
  const read = (name: string) => readRegular(join(dir, name), 64 * 1024 * 1024);
  const delta = verifyOpeningDelta(
    {
      manifest: await read('openings-manifest.json'),
      selection: await read('openings-selection.json'),
      freezeReport: await read('openings-freeze-report.json'),
      openingsSources: await read(set.sourcesFile),
      fixReceipts: await read('fix-openings-receipts.json'),
    },
    deps.openingPins,
    undefined,
    { freeze: flags.has('--freeze'), set: set.name },
  );
  return { dir, delta };
}
async function openingDeltaSources(
  flags: Map<string, string>,
  deps: CliDeps,
  needBytes: boolean,
): Promise<PlanSources> {
  const { dir, delta } = await loadOpeningDelta(flags, deps);
  return {
    plan: { verified: delta.verified, imageFormats: delta.imageFormats },
    staged: delta.staged as Record<string, StagedRecord>,
    descriptions: delta.descriptions,
    families: delta.families,
    bytesOf: async (object) => {
      if (!needBytes) throw new Error('bundle_required');
      return readRegular(join(dir, 'objects', object.sha256), 64 * 1024 * 1024);
    },
  };
}

/** Where plan inputs come from: the committed metadata (`--metadata embedded`) or the verified scratch set. */
async function planSources(
  flags: Map<string, string>,
  deps: CliDeps,
  needBytes: boolean,
): Promise<PlanSources> {
  if (flags.get('--delta') === 'openings') return openingDeltaSources(flags, deps, needBytes);
  if (flags.get('--metadata') === 'embedded' || deps.metadata) {
    const metadata = deps.metadata ?? loadSeedMetadata();
    return {
      plan: { metadata, imageFormats: {} },
      staged: undefined,
      bytesOf: async () => {
        throw new Error('bundle_required');
      },
    };
  }
  const scratch = requireScratch(flags);
  const verified = await loadVerified(scratch, deps);
  const out = join(scratch, 'out');
  const { stage } = await loadStage(out, verified);
  // Review M1: once the metadata is committed and pinned, the stage output (derived mobile files, height maps)
  // must rebuild to exactly the committed bytes. No-op while the pin is still null.
  assertStageBoundToMetadata(
    verified,
    stage,
    deps.committedMetadata,
    deps.pins,
    deps.data,
    deps.committedHeightMaps,
  );
  let bundle: Bundle | null = null;
  if (needBytes) {
    bundle = await loadBundle(scratch);
    verifyBundle(bundle, verified);
    if (bundle.tarSha256 !== stage.inputs.bundleSha256) throw new Error('stage_bundle_mismatch');
  }
  return {
    plan: {
      verified,
      imageFormats: stage.imageFormats,
      derivedMobile: derivedMobileOf(stage),
    },
    staged: stage.records as Record<string, StagedRecord>,
    bytesOf: async (object) => {
      if (bundle?.members.has(`files/${object.sha256}`)) return readMember(bundle, object.sha256);
      // Derived mobile files travel with the scratch set (and are re-hashed by `putVerified`).
      return readRegular(join(out, 'derived', `${object.sha256}.glb`));
    },
  };
}

const summary = (plan: ReturnType<typeof planSeedImport>) => ({
  counts: plan.counts,
  planSha256: plan.planSha256,
  uploadPlanSha256: plan.uploadPlanSha256,
  objects: plan.uploadPlan.length,
  bytes: plan.uploadPlan.reduce((n, o) => n + o.bytes, 0),
  issues: plan.records
    .filter((r) => r.class === 'CONFLICT' || r.class === 'BLOCK')
    .map((r) => ({ productKey: r.productKey, class: r.class, code: r.code })),
});
const exitFor = (plan: ReturnType<typeof planSeedImport>) =>
  plan.counts.BLOCK ? 2 : plan.counts.CONFLICT ? 3 : 0;
const toolCommit = (flags: Map<string, string>, env: Record<string, string | undefined>) => {
  const commit = flags.get('--tool-commit') ?? env.GIT_SHA ?? '';
  if (!/^[a-f0-9]{7,40}$/.test(commit)) throw new Error('tool_commit_required');
  return commit;
};
const conditional = (flags: Map<string, string>): ConditionalMode => {
  const value = flags.get('--conditional') ?? 'if-none-match';
  if (value !== 'if-none-match' && value !== 'head-then-put') throw new Error('invalid_arguments');
  return value;
};
/** A decimal count >= `min`; anything else (NaN, negative, fractional) is refused. */
const count = (text: string, min: number) => {
  if (!/^\d{1,6}$/.test(text) || Number(text) < min) throw new Error('invalid_arguments');
  return Number(text);
};
const print = (value: unknown) => console.log(JSON.stringify(value));
/** `--only a,b`: explicit modelIds, no empty or duplicate entry. */
const onlyIds = (text: string) => {
  const ids = text.split(',');
  if (
    ids.some((id) => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(id)) ||
    new Set(ids).size !== ids.length
  )
    throw new Error('invalid_arguments');
  return ids;
};

export async function run(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
  deps: CliDeps = {},
): Promise<number> {
  const [mode, ...args] = argv;
  const flags = parseFlags(args);
  if (!MODES.includes(mode ?? '')) throw new Error('invalid_mode');

  // ---- in-image checks (05h): no scratch directory, no database, no storage ----
  if (mode === 'verify' && (flags.has('--self-check') || flags.has('--smoke'))) {
    if (flags.size !== 1) throw new Error('invalid_arguments');
    print(flags.has('--self-check') ? selfCheck(env) : smoke());
    return 0;
  }
  if (flags.has('--self-check') || flags.has('--smoke')) throw new Error('invalid_arguments');

  // ---- CV2-05v-6c: `--kind attach` is its own path; the seed path below is unchanged ----
  const kind = flags.get('--kind') ?? 'seed';
  if (
    kind !== 'seed' &&
    kind !== 'attach' &&
    kind !== 'bulk' &&
    kind !== 'surface' &&
    kind !== 'object' &&
    kind !== 'slug-refold'
  )
    throw new Error('invalid_arguments');
  if (mode === 'revert' && kind !== 'slug-refold') throw new Error('invalid_arguments');
  if (mode === 'render' && kind !== 'surface') throw new Error('invalid_arguments');
  if (mode === 'freeze' && kind !== 'object') throw new Error('invalid_arguments');
  // CV2-16b1b: the surface wave selector and the derive input of `generate --set w1b` belong to the surface kind only.
  // CV2-04g S3: `--set c1|rec` also selects the object wave (`--kind object`).
  // CV2-16g3a: `--set g1a|g3a` also selects the set of `--delta openings` (seed kind).
  if (
    kind !== 'surface' &&
    ((flags.has('--set') && kind !== 'object' && !(kind === 'seed' && flags.has('--delta'))) ||
      flags.has('--input'))
  )
    throw new Error('invalid_arguments');
  if (kind === 'seed' && (flags.has('--max-chunks') || flags.has('--wave')))
    throw new Error('invalid_arguments');
  // CV2-16d1: the opening delta rides on the seed kind (batch kind SEED, so rollback/report work unchanged). `--hidden` (created
  // INACTIVE), `--only` (explicit modelIds, the canary) and `--after-canary` belong to `apply --delta openings` only.
  const delta = flags.get('--delta');
  if (delta !== undefined && (kind !== 'seed' || delta !== 'openings' || flags.has('--metadata')))
    throw new Error('invalid_arguments');
  if (
    (flags.has('--hidden') || flags.has('--only') || flags.has('--after-canary')) &&
    (!delta || mode !== 'apply')
  )
    throw new Error('invalid_arguments');
  if (flags.has('--only')) onlyIds(flags.get('--only')!);
  const deltaSet = delta ? deltaSetOf(flags) : undefined;
  // The canary (`--only`) and the step after it (`--after-canary`) are two applies with two plan shas, never one.
  if (flags.has('--only') && flags.has('--after-canary')) throw new Error('invalid_arguments');
  // CV2-16g1a live safety: outside a rehearsal an opening-delta apply is always hidden-first and always one of the two canary steps:
  // `--hidden --only <the canary ids, exactly>` or `--hidden --after-canary <batch>`. Nothing else reaches a non-rehearsal database.
  if (delta && mode === 'apply' && flags.get('--profile') !== 'live-rehearsal') {
    if (!flags.has('--hidden') || flags.has('--only') === flags.has('--after-canary'))
      throw new Error('invalid_arguments');
    if (
      flags.has('--only') &&
      JSON.stringify(onlyIds(flags.get('--only')!)) !== JSON.stringify(deltaSet!.canaryModelIds)
    )
      throw new Error('invalid_arguments');
  }
  // `--freeze` (verify --delta openings only) lets the upload-plan pin be unfilled so it can be printed for pinning.
  if (flags.has('--freeze') && (!delta || mode !== 'verify')) throw new Error('invalid_arguments');
  if (
    delta &&
    (flags.has('--scratch') || mode === 'stage' || mode === 'generate' || mode === 'local-seed')
  )
    throw new Error('invalid_arguments');
  // CV2-05f3 (4.11): the restored-live-copy profile runs a fixed set of modes and flags, checked before any input is read.
  // CV2-16g1a: the opening delta is rehearsed under its own pseudo-kind, so a plain seed rehearsal stays refused.
  assertRehearsalInvocation(
    flags.get('--profile'),
    mode!,
    delta ? 'opening-delta' : kind,
    flags.keys(),
  );
  // CV2-16b1a: the throw-away `scratch` profile is the surface and (CV2-16c1) object importers' only (seed, attach and bulk keep their
  // reviewed profiles).
  if (
    flags.get('--profile') === 'scratch' &&
    kind !== 'surface' &&
    kind !== 'object' &&
    kind !== 'slug-refold'
  )
    throw new Error('unexpected_target');
  // CV2-17: the slug refold (`refold-slugs`); its own flag allowlist and profile handling.
  if (kind === 'slug-refold') return runSlugRefold(mode!, flags, env);
  if (kind === 'attach') return runAttach(mode!, flags, env, deps);
  if (kind === 'bulk') return runBulk(mode!, flags, env, deps);
  // CV2-16b1a: the surface importer (paint W1a); `generate` here is the surface set's, never the seed's.
  if (kind === 'surface') return runSurface(mode!, flags, env, deps);
  // CV2-16c1: the object importer (16c spots); `freeze` is its Mac-only mode.
  if (kind === 'object') return runObject(mode!, flags, env, deps);

  // ---- CV2-16d1: `verify --delta openings` (no database, no storage): the pre-flight and the source of the upload-plan pin ----
  if (mode === 'verify' && delta) {
    const { delta: checked } = await loadOpeningDelta(flags, deps);
    print({
      ok: true,
      hashes: checked.hashes,
      selected: checked.verified.selected.length,
      uploadBytes: checked.report.uploadBytes,
    });
    return 0;
  }

  // ---- modes that never open a database connection ----
  if (mode === 'verify' || mode === 'stage' || mode === 'generate') {
    const scratch = requireScratch(flags);
    const verified = await loadVerified(scratch, deps);
    if (mode === 'verify') {
      const bundle = await loadBundle(scratch);
      const checked = verifyBundle(bundle, verified);
      print({
        ok: true,
        hashes: verified.hashes,
        selected: verified.selected.length,
        bundle: { sha256: bundle.tarSha256, files: checked.files, bytes: checked.bytes },
      });
      return 0;
    }
    if (mode === 'stage') {
      const bundle = await loadBundle(scratch);
      const { stage, derivedFiles } = await runStage({
        bundle,
        verified,
        outDir: join(scratch, 'out'),
      });
      print({
        ok: true,
        records: Object.keys(stage.records).length,
        derived: derivedFiles.map((d) => ({ sha256: d.sha256, bytes: d.bytes })),
      });
      return 0;
    }
    const repo = flags.get('--repo');
    if (!repo || !repo.startsWith('/')) throw new Error('invalid_arguments');
    const { stage } = await loadStage(join(scratch, 'out'), verified);
    // The stage must belong to this very bundle and its measurements must reproduce (review m1).
    await recheckStage(await loadBundle(scratch), verified, stage);
    print({ ok: true, ...(await generateMetadata({ verified, stage, repoRoot: repo })) });
    return 0;
  }

  if (mode === 'cleanup-demo-objects') {
    // No database connection: the ids file is authoritative (saved from the DB before the delete), the store is the
    // profile's local bucket, and a real run needs --yes and the object count of the dry run.
    const profile = flags.get('--profile') ?? '';
    const file = flags.get('--ids-file');
    if (!['e2e', 'local-catalog'].includes(profile) || !file || !file.startsWith('/'))
      throw new Error('unexpected_target');
    const target = resolveProfile(env, profile, { mutating: false });
    const result = await demoCleanup(
      connectStore(target, env),
      (await readRegular(file, 1024 * 1024)).toString('utf8'),
      {
        yes: flags.get('--yes') === '1',
        expectIds: flags.has('--expect-ids') ? count(flags.get('--expect-ids')!, 1) : undefined,
        expectObjects: flags.has('--expect-objects')
          ? count(flags.get('--expect-objects')!, 1)
          : undefined,
      },
    );
    print({ target: { bucket: target.bucket }, ...result });
    return 0;
  }

  const digest = flags.get('--plan-sha256');
  const remoteAssets = flags.get('--assets') === 'remote';
  if (mode === 'local-seed' && !deps.metadata && flags.get('--profile') !== 'local-catalog')
    throw new Error('unexpected_target');
  if (
    mode === 'apply' &&
    !delta &&
    !flags.get('--scratch') &&
    !deps.metadata &&
    !flags.has('--metadata')
  )
    throw new Error('scratch_required');
  // local-seed without --yes is a plan only: a read-only session (review m7).
  const mutating =
    mode === 'local-seed'
      ? flags.get('--yes') === '1'
      : !['snapshot', 'plan', 'report'].includes(mode!);
  // Inputs are read before any connection so a bad scratch set never opens one.
  const sources =
    mode === 'plan' || mode === 'apply' || mode === 'upload' || mode === 'report'
      ? await planSources(flags, deps, mode === 'upload')
      : mode === 'rollback' && flags.has('--purge-objects')
        ? await planSources(flags, deps, false)
        : null;
  // The embedded metadata is read (and its pin checked) before any connection, like every other input.
  const seedMetadata = mode === 'local-seed' ? (deps.metadata ?? loadSeedMetadata()) : null;
  const target = resolveProfile(env, flags.get('--profile') ?? '', {
    mutating,
    ack: flags.get('--ack'),
    planSha: digest ?? flags.get('--upload-plan-sha256'),
    remoteAssets: mode === 'local-seed' && remoteAssets,
  });
  const client = await connectTarget(target, { readOnly: !mutating });
  print({
    target: {
      database: target.database,
      schema: 'public',
      port: target.port,
      bucket: target.bucket,
    },
  });
  try {
    if (mode === 'snapshot') {
      console.log(JSON.stringify(await snapshot(client)));
      return 0;
    }
    if (
      sources &&
      (mode === 'plan' || mode === 'report' || mode === 'apply' || mode === 'upload')
    ) {
      const source = planSourceOf(sources.plan);
      const plan = planSeedImport({
        ...sources.plan,
        snapshot: requireVendorFreePlan(await snapshot(client, false, scopeOfSource(source))),
      });
      if (mode === 'plan') {
        print(summary(plan));
        return exitFor(plan);
      }
      if (mode === 'report') {
        const store = connectStore(target, env);
        const report = await buildReport(client, store, target, plan, source, {
          sample: flags.has('--sample') ? count(flags.get('--sample')!, 0) : 0,
        });
        print(report);
        return report.ok ? 0 : 2;
      }
      if (mode === 'upload') {
        if (!flags.get('--yes')) throw new Error('mutation_ack_required');
        if (flags.get('--upload-plan-sha256') !== plan.uploadPlanSha256)
          throw new Error('upload_plan_mismatch');
        const store = connectStore(target, env);
        print(
          await uploadObjects(store, plan.uploadPlan, sources.bytesOf, {
            yes: true,
            mode: conditional(flags),
          }),
        );
        return 0;
      }
      // apply
      const result = await apply(client, {
        plan: sources.plan,
        target,
        planSha256: digest ?? '',
        yes: flags.get('--yes') === '1',
        toolCommit: toolCommit(flags, env),
        staged: sources.staged,
        verifyPublicObject: publicVerifier(target.profile),
        ...(sources.descriptions ? { descriptions: sources.descriptions } : {}),
        ...(sources.families ? { families: sources.families } : {}),
        ...(flags.has('--hidden') ? { initialStatus: 'INACTIVE' as const } : {}),
        ...(flags.has('--only') ? { only: onlyIds(flags.get('--only')!) } : {}),
        ...(flags.has('--after-canary')
          ? {
              afterCanary: {
                batchId: flags.get('--after-canary')!,
                modelIds: deltaSetOf(flags).canaryModelIds,
              },
            }
          : {}),
      });
      print({ batchId: result.batchId, counts: result.counts });
      return result.counts.CONFLICT ? 3 : 0;
    }
    if (mode === 'probe') {
      if (!flags.get('--yes')) throw new Error('mutation_ack_required');
      print(await probeConditionalPut(connectStore(target, env)));
      return 0;
    }
    if (mode === 'local-seed') {
      const metadata = seedMetadata!;
      const assets = (flags.get('--assets') ?? 'mirror') as 'mirror' | 'remote' | 'none';
      if (!['mirror', 'remote', 'none'].includes(assets)) throw new Error('invalid_arguments');
      const yes = flags.get('--yes') === '1';
      const result = await localSeed({
        client,
        target,
        metadata,
        assets,
        store: assets === 'mirror' ? connectStore(target, env) : undefined,
        source: assets === 'mirror' ? (deps.mirrorSource ?? createHttpSource({})) : undefined,
        limit: flags.has('--limit') ? count(flags.get('--limit')!, 1) : undefined,
        planSha256: digest ?? null,
        yes,
        toolCommit: yes ? toolCommit(flags, env) : '0000000',
        verifyPublicObject: publicVerifier(target.profile, assets === 'remote'),
        mode: conditional(flags),
      });
      print({ ...summary(result.plan), mirror: result.mirror, batchId: result.batchId });
      return exitFor(result.plan);
    }
    const mutation = {
      batchId: flags.get('--batch') ?? '',
      planSha256: digest ?? '',
      yes: flags.get('--yes') === '1',
      target,
    };
    if (mode === 'rollback') {
      // Everything that can fail about the purge is checked BEFORE the rollback commits (review M2).
      let purge: { store: ReturnType<typeof connectStore>; plan: SeedObject[] } | null = null;
      if (flags.has('--purge-objects')) {
        const store = connectStore(target, env);
        const plan = planSeedImport(sources!.plan).uploadPlan;
        await assertPurgePreconditions(client, store, target, mutation.batchId, plan);
        purge = { store, plan };
      }
      const result = await rollback(client, mutation);
      // Local profiles only; deletes exactly the batch's upload-plan keys of products that are gone.
      const purged = purge
        ? await purgeObjects(client, purge.store, target, mutation.batchId, purge.plan)
        : null;
      print({ ...result, purged });
      // A partial rollback or a foreign object left in place must not read as success in scripts.
      return result.retained.length || purged?.foreign ? 3 : 0;
    }
    print(
      await changeStatus(client, mutation, mode === 'deactivate' ? 'DEACTIVATE' : 'REACTIVATE'),
    );
    return 0;
  } finally {
    await client.end();
  }
}

/**
 * Stable error codes only: a message is printed when it has the snake_case code shape AND starts with a
 * known prefix. Anything else (SQL text, paths, connection strings, zod dumps) becomes `catalog_import_failed`.
 */
const CODE_SHAPE = /^[a-z][a-z0-9_]{0,60}(:[A-Za-z0-9_.-]{1,80}){0,3}$/;
const CODE_PREFIXES = [
  'unexpected_',
  'reference_scan_',
  'plan_',
  'mutation_',
  'batch_',
  'public_object_',
  'stage_',
  'invalid_',
  'verified_inputs_',
  'image_format_',
  'seed_',
  'gate_',
  'mobile_',
  'input_pin_mismatch',
  'bundle_',
  'facts_mismatch',
  'height_map_',
  'derived_',
  'object_',
  'upload_',
  'cleanup_',
  'mirror_',
  'http_',
  'purge_',
  'metadata_',
  'conditional_',
  'scratch_',
  'tool_commit_',
  'defaults_',
  'registry_',
  'family_',
  'attach_',
  'bulk_',
  'slug_',
  'asset_',
  'chunk_',
  'category_',
  'selection_',
  'additions_',
  'labels_',
  'anchor_',
  'no_matching_',
  'canary_',
  'selected_',
  'licence_',
  'record_',
  'multi_model_',
  'category_role_',
  'image_set_',
  'pin_marker_',
  'file_',
  'read_cap_',
  'not_regular_',
  // CV2-16b1a
  'surface_',
  'palette_',
  'generate_',
  // CV2-16c1 (`object_` is listed above)
  'freeze_',
  'origin_',
  // CV2-17
  'refold_',
  // CV2-16d1
  'opening_',
  'only_',
  'fixture_',
];
export function cliFailure(error: unknown): { code: string; exitCode: number } {
  const message = error instanceof Error ? error.message : '';
  // Postgres timeouts carry their SQLSTATE: a stable code instead of the scrubbed generic failure (the importer's own bounded waits).
  const sqlstate = (error as { code?: unknown } | null)?.code;
  if (sqlstate === '55P03') return { code: 'lock_timeout', exitCode: 2 };
  if (sqlstate === '57014') return { code: 'statement_timeout', exitCode: 2 };
  const code =
    CODE_SHAPE.test(message) && CODE_PREFIXES.some((p) => message.startsWith(p))
      ? message
      : 'catalog_import_failed';
  return {
    code,
    exitCode:
      code === 'unexpected_target' || code === 'unexpected_store'
        ? 5
        : code === 'plan_stale'
          ? 4
          : code === 'plan_conflict' ||
              code === 'slug_taken' ||
              code === 'slug_changed_during_apply'
            ? 3
            : 2,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  run(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      const failure = cliFailure(error);
      console.error(failure.code);
      process.exitCode = failure.exitCode;
    });
