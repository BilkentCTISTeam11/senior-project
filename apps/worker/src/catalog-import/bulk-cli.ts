/**
 * CV2-05f3: the `--kind bulk` side of the importer CLI (spec 4.7-4.11, 5.3). `cli.ts` dispatches here as soon as it has parsed the flags, so the seed
 * and attach paths are untouched.
 *
 *   verify | stage      offline (no database, no network): the run-2 inputs, `anchors.json` for the exporter, the shards, `out/stage.json`
 *   snapshot            read-only description of the target
 *   plan | report       read-only
 *   upload              object store only (no database): per chunk, parallel HEAD/PUT, `out/upload-KKK.json`
 *   apply               chunked, canary first (`--max-chunks`, `--after-canary`), halt latch inside every chunk transaction
 *   rollback | deactivate | reactivate   per batch (`--batch`) or the whole wave (`--wave`)
 */
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import {
  BULK_IMPORT_PINS,
  bulkAnchorListBytes,
  planBulkImport,
} from '@keyif/catalog-manifest/bulk-import';
import {
  applyBulk,
  bulkExitCode,
  bulkKillSwitch,
  bulkSummary,
  planBulk,
  reportBulk,
  uploadBulk,
  type BulkSwitchMode,
} from './bulk.js';
import { openBulkBundle, verifyBulkBundle } from './bulk-bundle.js';
import { anchorsDigest, loadBulkSet, loadBulkVerified, type BulkDeps } from './bulk-set.js';
import { runBulkStage } from './bulk-stage.js';
import { ensurePrivateDir, readRegular, writeNewFile } from './fsutil.js';
import { resolveProfile } from './profile.js';
import { publicVerifier } from './public-http.js';
import { snapshot } from './snapshot.js';
import { connectStore, connectTarget } from './target.js';
import type { ConditionalMode } from './upload.js';

const BULK_MODES = [
  'verify',
  'stage',
  'snapshot',
  'plan',
  'upload',
  'apply',
  'report',
  'rollback',
  'deactivate',
  'reactivate',
];
const OFFLINE = ['verify', 'stage'];
const SWITCH = ['rollback', 'deactivate', 'reactivate'];
const print = (value: unknown) => console.log(JSON.stringify(value));
const count = (text: string, min: number, max = 999_999) => {
  if (!/^\d{1,6}$/.test(text) || Number(text) < min || Number(text) > max)
    throw new Error('invalid_arguments');
  return Number(text);
};

export async function runBulk(
  mode: string,
  flags: Map<string, string>,
  env: Record<string, string | undefined>,
  deps: BulkDeps,
): Promise<number> {
  if (!BULK_MODES.includes(mode)) throw new Error('invalid_arguments');
  const kill = SWITCH.includes(mode);
  const offline = OFFLINE.includes(mode);
  // Flags that do not belong to the mode are refused, not ignored.
  for (const flag of ['--purge-objects', '--metadata', '--assets', '--limit'])
    if (flags.has(flag)) throw new Error('invalid_arguments');
  const only = (flag: string, ...modes: string[]) => {
    if (flags.has(flag) && !modes.includes(mode)) throw new Error('invalid_arguments');
  };
  only('--max-chunks', 'apply');
  only('--after-canary', 'apply');
  only('--sample', 'report');
  only('--chunk', 'upload');
  only('--chunk-products', 'plan', 'upload', 'apply', 'report');
  only('--upload-plan-sha256', 'upload');
  only('--conditional', 'upload');
  only('--wave', 'rollback', 'deactivate', 'reactivate');
  only('--batch', 'rollback', 'deactivate', 'reactivate');
  if (kill && flags.has('--wave') === flags.has('--batch')) throw new Error('invalid_arguments');
  if (
    offline &&
    (flags.has('--profile') ||
      flags.has('--ack') ||
      flags.has('--plan-sha256') ||
      flags.has('--yes'))
  )
    throw new Error('invalid_arguments');
  if (kill || mode === 'snapshot') {
    if (flags.has('--scratch')) throw new Error('invalid_arguments');
  }
  const afterCanary = flags.get('--after-canary');
  if (afterCanary !== undefined && !/^[a-f0-9-]{36}$/.test(afterCanary))
    throw new Error('invalid_arguments');
  const conditional = flags.get('--conditional') ?? 'if-none-match';
  if (conditional !== 'if-none-match' && conditional !== 'head-then-put')
    throw new Error('invalid_arguments');
  const maxChunks = flags.has('--max-chunks') ? count(flags.get('--max-chunks')!, 1) : undefined;
  const chunk = flags.has('--chunk') ? count(flags.get('--chunk')!, 0) : undefined;
  const chunkProducts = flags.has('--chunk-products')
    ? count(flags.get('--chunk-products')!, 1, 500)
    : undefined;

  // ---- offline modes: no profile, no connection ----
  if (offline) {
    const scratch = flags.get('--scratch');
    if (!scratch || !scratch.startsWith('/')) throw new Error('scratch_required');
    const verified = deps.bulkSet?.verified ?? (await loadBulkVerified(scratch, deps));
    if (mode === 'verify') {
      // `anchors.json` for the exporter: exactly the verified anchor list, created exclusively; an existing file must hold the same bytes.
      const anchors = bulkAnchorListBytes(verified);
      const out = join(scratch, 'out');
      await ensurePrivateDir(out);
      try {
        await writeNewFile(join(out, 'anchors.json'), anchors);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (
          (await readRegular(join(out, 'anchors.json'), 16 * 1024 * 1024)).toString('utf8') !==
          anchors
        )
          throw new Error('anchors_exists_different', { cause: error });
      }
      let bundle: Record<string, unknown> | undefined;
      const present = await readFile(join(scratch, 'bundle', 'bulk-export-index.json')).then(
        () => true,
        () => false,
      );
      if (present) {
        const opened = await openBulkBundle(join(scratch, 'bundle'));
        const checked = verifyBulkBundle(opened, verified);
        bundle = {
          indexSha256: opened.indexSha256,
          shards: opened.shards.length,
          files: checked.files,
          bytes: checked.bytes,
        };
      }
      print({
        ok: true,
        hashes: verified.hashes,
        anchors: verified.anchors.length,
        anchorsSha256: anchorsDigest(verified),
        ...(bundle ? { bundle } : {}),
      });
      return 0;
    }
    const bundle = await openBulkBundle(join(scratch, 'bundle'));
    const stage = await runBulkStage({ bundle, verified, outDir: join(scratch, 'out') });
    print({
      ok: true,
      records: Object.keys(stage.stage.records).length,
      stageSha256: stage.sha256,
      exportIndexSha256: stage.exportIndexSha256,
    });
    return 0;
  }

  const digest = flags.get('--plan-sha256');
  const mutating = !['plan', 'report', 'snapshot'].includes(mode);
  // Inputs are read before any connection so a bad scratch set never opens one.
  let set = null as Awaited<ReturnType<typeof loadBulkSet>> | null;
  if (!kill && mode !== 'snapshot') {
    if (deps.bulkSet) set = { ...deps.bulkSet, chunkProducts };
    else {
      const scratch = flags.get('--scratch');
      if (!scratch || !scratch.startsWith('/')) throw new Error('scratch_required');
      set = await loadBulkSet(scratch, deps, { chunkProducts });
    }
  }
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
    // The object plan does not depend on the live state: no database is opened for an upload.
    if (!flags.get('--yes')) throw new Error('mutation_ack_required');
    const plan = planBulkImport({ verified: set!.verified, stage: set!.stage, chunkProducts });
    if (flags.get('--upload-plan-sha256') !== plan.uploadPlanSha256)
      throw new Error('upload_plan_mismatch');
    print(
      await uploadBulk(connectStore(target, env), set!, plan, {
        yes: true,
        chunk,
        mode: conditional as ConditionalMode,
        outDir: join(set!.scratch ?? '/nonexistent', 'out'),
      }),
    );
    return 0;
  }
  const client = await connectTarget(target, { readOnly: !mutating });
  try {
    if (mode === 'snapshot') {
      console.log(JSON.stringify(await snapshot(client)));
      return 0;
    }
    if (kill) {
      const pins = deps.bulkPins ?? BULK_IMPORT_PINS;
      if (!pins.selectionR4BulkSha256 || !pins.reportSha256) throw new Error('bulk_pins_unset');
      const result = await bulkKillSwitch(client, mode as BulkSwitchMode, {
        target,
        yes: flags.get('--yes') === '1',
        planSha256: digest ?? '',
        batchId: flags.get('--batch'),
        wave: flags.has('--wave')
          ? { selectionSha256: pins.selectionR4BulkSha256, reportSha256: pins.reportSha256 }
          : undefined,
        // one line per batch as it completes: a failure on batch k still leaves the record of batches 1..k-1
        onBatch: (batch) => print({ batch }),
      });
      print({
        summary: { batches: result.batches.length, halted: result.halted, cleared: result.cleared },
      });
      // A partial rollback (an anchor retained because it has siblings or a reference) must not read as success in scripts.
      return result.batches.some(
        (b) => Array.isArray(b.result.retained) && b.result.retained.length,
      )
        ? 3
        : 0;
    }
    if (mode === 'plan') {
      const planned = await planBulk(client, set!);
      print(bulkSummary(planned, set!));
      return bulkExitCode(planned.plan);
    }
    if (mode === 'report') {
      const { plan } = await planBulk(client, set!);
      const report = await reportBulk(client, connectStore(target, env), target, set!, plan, {
        sample: flags.has('--sample') ? count(flags.get('--sample')!, 0) : 0,
      });
      print(report);
      return report.ok ? 0 : 2;
    }
    // apply
    const commit = flags.get('--tool-commit') ?? env.GIT_SHA ?? '';
    if (!/^[a-f0-9]{7,40}$/.test(commit)) throw new Error('tool_commit_required');
    const result = await applyBulk(client, {
      set: set!,
      target,
      planSha256: digest ?? '',
      yes: flags.get('--yes') === '1',
      toolCommit: commit,
      verifyPublicObject: publicVerifier(target.profile),
      maxChunks,
      afterCanary,
    });
    print(result);
    return result.counts.CONFLICT ? 3 : 0;
  } finally {
    await client.end();
  }
}
