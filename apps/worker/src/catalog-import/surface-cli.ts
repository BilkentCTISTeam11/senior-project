/**
 * CV2-16b1a: the `--kind surface` side of the importer CLI (spec §6). `cli.ts` dispatches here as soon as it has parsed the flags, so the
 * seed, attach and bulk paths are untouched.
 *
 *   generate            Mac only, offline, paint only: thumbnails into `<scratch>/objects/`, the frozen set + its pin into `--repo`
 *   render              Mac or anywhere, offline, verify-only: re-renders the thumbnails into `<scratch>/objects/` and compares them with the
 *                       pinned shas (never rewrites the set or its pin)
 *   verify              offline: pins, schema, every object's bytes; writes `out/verify.json` (sha = pinned verify-report sha)
 *   snapshot | plan | report   read-only
 *   upload              object store only (no database)
 *   apply               chunked, canary first (`--max-chunks`, `--after-canary`), halt latch inside every chunk transaction
 *   rollback | deactivate | reactivate   per batch (`--batch`) or the whole wave (`--wave`); never `--purge-objects`
 */
import {
  loadNamedSurfaceSet,
  surfaceUploadPlanSha256,
  type LoadedSurfaceSet,
  type SurfaceSetName,
} from '@keyif/catalog-manifest/surface-import';
import type { HeadVerifier } from './apply.js';
import { resolveProfile } from './profile.js';
import { publicVerifier } from './public-http.js';
import {
  applySurface,
  generateSurface,
  generateTexturedSurface,
  renderSurface,
  planSurface,
  reportSurface,
  snapshotSurface,
  surfaceExitCode,
  surfaceKillSwitch,
  surfaceSummary,
  surfaceWaveOf,
  uploadSurface,
  verifySurface,
  type SurfaceSwitchMode,
} from './surface.js';
import { connectStore, connectTarget } from './target.js';
import type { ConditionalMode } from './upload.js';

/** Code-level seams for tests (never reachable from argv). */
export interface SurfaceDeps {
  /** A loaded set instead of the embedded, pinned one. */
  surfaceSet?: LoadedSurfaceSet;
  /** The apply preflight instead of the public HEAD (a scratch run whose local bucket policy does not publish `catalog/surfaces/*`). */
  surfaceVerifyPublicObject?: HeadVerifier;
}
export const SURFACE_MODES = [
  'generate',
  'render',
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
const OFFLINE = ['generate', 'render', 'verify'];
const SWITCH = ['rollback', 'deactivate', 'reactivate'];
const print = (value: unknown) => console.log(JSON.stringify(value));

export async function runSurface(
  mode: string,
  flags: Map<string, string>,
  env: Record<string, string | undefined>,
  deps: SurfaceDeps = {},
): Promise<number> {
  if (!SURFACE_MODES.includes(mode)) throw new Error('invalid_arguments');
  const kill = SWITCH.includes(mode);
  const offline = OFFLINE.includes(mode);
  // §6: object deletion is never part of this kind (content-addressed keys may be shared by later waves).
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
  only('--repo', 'generate', 'render');
  // CV2-16b1b: `--input` is the derive directory of `generate --set w1b`.
  only('--input', 'generate');
  const setName = (flags.get('--set') ?? 'w1a') as SurfaceSetName;
  if (setName !== 'w1a' && setName !== 'w1b') throw new Error('invalid_arguments');
  // A test seam's set must be the named wave (never a W1a set acting as W1b or the reverse).
  if (deps.surfaceSet && (deps.surfaceSet.name ?? 'w1a') !== setName)
    throw new Error('invalid_arguments');
  const pinned = () => deps.surfaceSet ?? loadNamedSurfaceSet(setName);
  only('--max-chunks', 'apply');
  only('--after-canary', 'apply');
  only('--upload-plan-sha256', 'upload');
  only('--conditional', 'upload');
  only('--wave', ...SWITCH);
  only('--batch', ...SWITCH);
  // `--scratch` is read by generate, verify and upload; the other modes accept and ignore it (the wrapper passes it through).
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
    if (mode === 'render') {
      const repo = flags.get('--repo');
      if (!repo || !repo.startsWith('/')) throw new Error('invalid_arguments');
      print(
        await renderSurface({ repoRoot: repo, scratch, loaded: deps.surfaceSet, set: setName }),
      );
      return 0;
    }
    if (mode === 'generate') {
      // §6: generate never runs next to a live or rehearsal switch, nor in a production process (the wrapper refuses it too).
      if (
        env.CATALOG_IMPORT_LIVE !== undefined ||
        env.CATALOG_IMPORT_REHEARSAL !== undefined ||
        env.NODE_ENV === 'production'
      )
        throw new Error('unexpected_target');
      const repo = flags.get('--repo');
      if (!repo || !repo.startsWith('/')) throw new Error('invalid_arguments');
      const inputDir = flags.get('--input');
      if (setName === 'w1b' ? !inputDir?.startsWith('/') : inputDir !== undefined)
        throw new Error('invalid_arguments');
      print({
        ok: true,
        ...(setName === 'w1b'
          ? await generateTexturedSurface({ repoRoot: repo, scratch, input: inputDir! })
          : await generateSurface({ repoRoot: repo, scratch })),
      });
      return 0;
    }
    print(await verifySurface(scratch, pinned()));
    return 0;
  }

  // The pinned set is loaded before any connection: an unpinned or changed set never opens one.
  const loaded = pinned();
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
    if (flags.get('--upload-plan-sha256') !== surfaceUploadPlanSha256(loaded.set))
      throw new Error('upload_plan_mismatch');
    print(
      await uploadSurface(connectStore(target, env), loaded, scratch, {
        yes: true,
        mode: conditional as ConditionalMode,
      }),
    );
    return 0;
  }
  const client = await connectTarget(target, { readOnly: !mutating });
  try {
    if (mode === 'snapshot') {
      print(await snapshotSurface(client, loaded));
      return 0;
    }
    if (kill) {
      const result = await surfaceKillSwitch(client, mode as SurfaceSwitchMode, {
        target,
        yes: flags.get('--yes') === '1',
        planSha256: digest ?? '',
        batchId: flags.get('--batch'),
        wave: flags.has('--wave') ? surfaceWaveOf(loaded) : undefined,
        onBatch: (batch) => print({ batch }),
      });
      print({
        summary: { batches: result.batches.length, halted: result.halted, cleared: result.cleared },
      });
      return result.batches.some(
        (b) => Array.isArray(b.result.retained) && b.result.retained.length,
      )
        ? 3
        : 0;
    }
    if (mode === 'plan') {
      const planned = await planSurface(client, loaded);
      print(surfaceSummary(planned));
      return surfaceExitCode(planned.plan);
    }
    if (mode === 'report') {
      const { plan } = await planSurface(client, loaded);
      const report = await reportSurface(
        client,
        connectStore(target, env),
        loaded,
        plan,
        target.publicUrl,
      );
      print(report);
      return report.ok ? 0 : 2;
    }
    // apply
    const commit = flags.get('--tool-commit') ?? env.GIT_SHA ?? '';
    if (!/^[a-f0-9]{7,40}$/.test(commit)) throw new Error('tool_commit_required');
    const result = await applySurface(client, {
      loaded,
      target,
      planSha256: digest ?? '',
      yes: flags.get('--yes') === '1',
      toolCommit: commit,
      verifyPublicObject: deps.surfaceVerifyPublicObject ?? publicVerifier(target.profile),
      maxChunks,
      afterCanary,
    });
    print(result);
    return result.counts.CONFLICT ? 3 : 0;
  } finally {
    await client.end();
  }
}
