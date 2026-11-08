/**
 * CV2-16c1: the `--kind object` side of the importer CLI (spec §4). `cli.ts` dispatches here as soon as it has parsed the flags, so the
 * seed, attach, bulk and surface paths are untouched.
 *
 *   freeze              Mac only, offline: the server's generator output (`--gen DIR`) → objects in `<scratch>/objects/`, the frozen set + its
 *                       pin into `--repo`, the sample sheet; refuses any live or rehearsal switch and a production process
 *   verify              offline: pins, schema, every object's bytes, every record's facts (origin, dims, Glow, re-derived mobile, names);
 *                       writes `out/verify.json` (sha = pinned verify-report sha)
 *   snapshot | plan | report   read-only
 *   upload              object store only (no database)
 *   apply               chunked, canary first (`--max-chunks`, `--after-canary`), halt latch inside every chunk transaction
 *   rollback | deactivate | reactivate   per batch (`--batch`) or the whole wave (`--wave`); never `--purge-objects`
 *
 * CV2-04g S3: every mode takes `--set c1|rec` (default `c1`): `rec` selects the recessed ceiling downlight set (its own pin, set file, params
 * and wave identity; `--wave` of the kill switch then means THAT set's wave). `c1` behaves exactly as before.
 */
import {
  OBJECT_WAVES,
  loadObjectWave,
  objectUploadPlanSha256,
  type LoadedObjectSet,
  type ObjectWave,
} from '@keyif/catalog-manifest/object-import';
import { existsSync, readFileSync } from 'node:fs';
import type { HeadVerifier } from './apply.js';
import {
  applyObject,
  freezeObject,
  objectExitCode,
  objectKillSwitch,
  objectSummary,
  objectWaveOf,
  planObject,
  reportObject,
  snapshotObject,
  uploadObjectSet,
  verifyObject,
  type ObjectSwitchMode,
} from './object.js';
import { resolveProfile } from './profile.js';
import { publicVerifier } from './public-http.js';
import { connectStore, connectTarget } from './target.js';
import type { ConditionalMode } from './upload.js';

/** Code-level seams for tests (never reachable from argv). */
export interface ObjectDeps {
  /** A loaded set instead of the embedded, pinned one. */
  objectSet?: LoadedObjectSet;
  /** The apply preflight instead of the public HEAD (a scratch run whose local bucket policy does not publish `catalog/objects/*`). */
  objectVerifyPublicObject?: HeadVerifier;
}
export const OBJECT_MODES = [
  'freeze',
  'verify',
  'snapshot',
  'plan',
  'upload',
  'apply',
  'report',
  'rollback',
  'deactivate',
  'reactivate',
];
const OFFLINE = ['freeze', 'verify'];
/**
 * The committed set as this process sees it. The worker imports `@keyif/catalog-manifest/object-import` from the package's BUILT `dist/`:
 * after `freeze` + `generate-seed-data` on the Mac, a `dist/` built before them still embeds the null pin. When the checkout's source next
 * to this file is already pinned, the refusal says so (`object_set_unpinned:stale_build`: run `pnpm --filter @keyif/catalog-manifest build`)
 * instead of the plain `object_set_unpinned`. In an image without sources the plain code stays.
 */
export function loadCommittedObjectSet(
  sourceUrl: URL = new URL(
    '../../../../packages/catalog-manifest/src/object-import.ts',
    import.meta.url,
  ),
  load?: () => LoadedObjectSet,
  wave: ObjectWave = 'c1',
): LoadedObjectSet {
  try {
    return (load ?? (() => loadObjectWave(wave)))();
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'object_set_unpinned') throw error;
    const source = (() => {
      try {
        return existsSync(sourceUrl) ? readFileSync(sourceUrl, 'utf8') : '';
      } catch {
        return '';
      }
    })();
    if (
      new RegExp(
        `${wave}: \\{ setSha256: '[a-f0-9]{64}', verifyReportSha256: '[a-f0-9]{64}' \\},`,
      ).test(source)
    )
      throw new Error('object_set_unpinned:stale_build', { cause: error });
    throw error;
  }
}
const SWITCH = ['rollback', 'deactivate', 'reactivate'];
const print = (value: unknown) => console.log(JSON.stringify(value));

export async function runObject(
  mode: string,
  flags: Map<string, string>,
  env: Record<string, string | undefined>,
  deps: ObjectDeps = {},
): Promise<number> {
  if (!OBJECT_MODES.includes(mode)) throw new Error('invalid_arguments');
  const kill = SWITCH.includes(mode);
  const offline = OFFLINE.includes(mode);
  // Object deletion is never part of this kind (content-addressed keys may be shared by later waves).
  for (const flag of [
    '--purge-objects',
    '--metadata',
    '--assets',
    '--limit',
    '--chunk',
    '--chunk-products',
  ])
    if (flags.has(flag)) throw new Error('invalid_arguments');
  const only = (flag: string, ...modes: string[]) => {
    if (flags.has(flag) && !modes.includes(mode)) throw new Error('invalid_arguments');
  };
  // CV2-04g S3: the object wave (`c1` default, `rec` = the recessed downlights).
  const setFlag = flags.get('--set') ?? 'c1';
  if (!(OBJECT_WAVES as readonly string[]).includes(setFlag)) throw new Error('invalid_arguments');
  const wave = setFlag as ObjectWave;
  const loadWave = () => deps.objectSet ?? loadCommittedObjectSet(undefined, undefined, wave);
  only('--repo', 'freeze');
  only('--gen', 'freeze');
  only('--max-chunks', 'apply');
  only('--after-canary', 'apply');
  only('--upload-plan-sha256', 'upload');
  only('--conditional', 'upload');
  only('--wave', ...SWITCH);
  only('--batch', ...SWITCH);
  if (flags.has('--scratch') && (kill || mode === 'snapshot')) throw new Error('invalid_arguments');
  only('--tool-commit', 'apply');
  if (kill && flags.has('--wave') === flags.has('--batch')) throw new Error('invalid_arguments');
  if (kill && flags.has('--wave') && flags.get('--wave') !== '1')
    throw new Error('invalid_arguments');
  const afterCanary = flags.get('--after-canary');
  if (afterCanary !== undefined && !/^[a-f0-9-]{36}$/.test(afterCanary))
    throw new Error('invalid_arguments');
  const conditional = flags.get('--conditional') ?? 'if-none-match';
  if (conditional !== 'if-none-match' && conditional !== 'head-then-put')
    throw new Error('invalid_arguments');
  let maxChunks: number | undefined;
  if (flags.has('--max-chunks')) {
    const text = flags.get('--max-chunks')!;
    if (!/^[1-9]\d{0,3}$/.test(text)) throw new Error('invalid_arguments');
    maxChunks = Number(text);
  }
  const scratch = flags.get('--scratch');

  // ---- offline modes: no profile, no connection ----
  if (offline) {
    if (
      flags.has('--profile') ||
      flags.has('--ack') ||
      flags.has('--plan-sha256') ||
      flags.has('--yes')
    )
      throw new Error('invalid_arguments');
    if (!scratch || !scratch.startsWith('/')) throw new Error('scratch_required');
    if (mode === 'freeze') {
      // Mac only: never next to a live or rehearsal switch, nor in a production process (the wrapper refuses it too).
      if (
        env.CATALOG_IMPORT_LIVE !== undefined ||
        env.CATALOG_IMPORT_REHEARSAL !== undefined ||
        env.NODE_ENV === 'production'
      )
        throw new Error('unexpected_target');
      const repo = flags.get('--repo');
      const gen = flags.get('--gen');
      if (!repo || !repo.startsWith('/') || !gen || !gen.startsWith('/'))
        throw new Error('invalid_arguments');
      print({
        ok: true,
        ...(await freezeObject({ repoRoot: repo, scratch, gen, wave })),
        // The pin is in the source now; the embedded copy and the worker's view of it follow only after these two steps.
        next: [
          'node packages/catalog-manifest/scripts/generate-seed-data.mjs',
          'pnpm --filter @keyif/catalog-manifest build',
          `node --import tsx apps/worker/src/catalog-import/cli.ts verify --kind object --set ${wave} --scratch <scratch>`,
        ],
      });
      return 0;
    }
    print(await verifyObject(scratch, loadWave()));
    return 0;
  }

  // The pinned set is loaded before any connection: an unpinned or changed set never opens one.
  const loaded = loadWave();
  const digest = flags.get('--plan-sha256');
  const mutating = !['plan', 'report', 'snapshot'].includes(mode);
  const target = resolveProfile(env, flags.get('--profile') ?? '', {
    mutating,
    ack: flags.get('--ack'),
    planSha: digest ?? flags.get('--upload-plan-sha256'),
  });
  print({
    target: {
      database: target.database,
      schema: 'public',
      port: target.port,
      bucket: target.bucket,
    },
  });
  if (mode === 'upload') {
    if (!flags.get('--yes')) throw new Error('mutation_ack_required');
    if (!scratch || !scratch.startsWith('/')) throw new Error('scratch_required');
    if (flags.get('--upload-plan-sha256') !== objectUploadPlanSha256(loaded.set))
      throw new Error('upload_plan_mismatch');
    print(
      await uploadObjectSet(connectStore(target, env), loaded, scratch, {
        yes: true,
        mode: conditional as ConditionalMode,
      }),
    );
    return 0;
  }
  const client = await connectTarget(target, { readOnly: !mutating });
  try {
    if (mode === 'snapshot') {
      print(await snapshotObject(client, loaded));
      return 0;
    }
    if (kill) {
      const result = await objectKillSwitch(client, mode as ObjectSwitchMode, {
        target,
        yes: flags.get('--yes') === '1',
        planSha256: digest ?? '',
        batchId: flags.get('--batch'),
        wave: flags.has('--wave') ? objectWaveOf(loaded) : undefined,
        onBatch: (batch) => print({ batch }),
      });
      print({
        summary: { batches: result.batches.length, halted: result.halted, cleared: result.cleared },
      });
      return result.batches.some(
        (b) =>
          (Array.isArray(b.result.retained) && b.result.retained.length) ||
          (Array.isArray(b.result.familiesRetained) && b.result.familiesRetained.length),
      )
        ? 3
        : 0;
    }
    if (mode === 'plan') {
      const planned = await planObject(client, loaded);
      print(objectSummary(planned));
      return objectExitCode(planned.plan);
    }
    if (mode === 'report') {
      const { plan } = await planObject(client, loaded);
      const report = await reportObject(client, connectStore(target, env), loaded, plan);
      print(report);
      return report.ok ? 0 : 2;
    }
    // apply
    const commit = flags.get('--tool-commit') ?? env.GIT_SHA ?? '';
    if (!/^[a-f0-9]{7,40}$/.test(commit)) throw new Error('tool_commit_required');
    const result = await applyObject(client, {
      loaded,
      target,
      planSha256: digest ?? '',
      yes: flags.get('--yes') === '1',
      toolCommit: commit,
      verifyPublicObject: deps.objectVerifyPublicObject ?? publicVerifier(target.profile),
      maxChunks,
      afterCanary,
    });
    print(result);
    return result.counts.CONFLICT ? 3 : 0;
  } finally {
    await client.end();
  }
}
