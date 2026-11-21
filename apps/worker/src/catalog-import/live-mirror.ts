/**
 * M9-1b: copy of the live catalogue into a LOCAL database for matching (spec docs/tasks/mobile/M9-1b-catalog-import-spec.md, rev 2).
 *
 *   pnpm --filter @keyif/worker exec node --import tsx src/catalog-import/live-mirror.ts --snapshot <dir> [--offline]
 *     dry run (default): plan from the snapshot, then a READ-ONLY comparison with the target database
 *   ... --snapshot <dir> --tool-commit <sha> --apply --ack <12 hex of the dry-run plan digest>
 *   ... --snapshot <dir> --rollback --batch <id> [--apply --ack <12 hex printed by the rollback preview>]
 *
 * On keyif_m9 the apply ack is printed by the database dry run (plan digest + dry-run diff) and apply repeats that dry run first.
 *
 * Flags: --target keyif_m9_catalog (default) | keyif_m9 together with --allow-room-db keyif_m9; --asset-base <origin> (default
 * https://assets.renoda.app); --offline (no database at all). The connection URL is built by `resolveM9CatalogTarget`, never from
 * DATABASE_URL. Nothing is downloaded and nothing is uploaded: stored URLs point at the asset base.
 */
import { pathToFileURL } from 'node:url';
import type pg from 'pg';
import { readSnapshot } from './live-mirror-input.js';
import { batchIdOf, buildPlan, LIVE_ASSET_ORIGIN, type MirrorPlan } from './live-mirror-plan.js';
import {
  applyAck,
  applyPlan,
  applyRollback,
  assertLocalServer,
  dryRunReport,
  rollbackPreview,
  verifyApplied,
} from './live-mirror-write.js';
import { M9_ROOM_DATABASE, resolveM9CatalogTarget, type ImportTarget } from './profile.js';
import { connectTarget } from './target.js';

const VALUE_FLAGS = new Set([
  '--snapshot',
  '--tool-commit',
  '--target',
  '--allow-room-db',
  '--asset-base',
  '--ack',
  '--batch',
]);
const BOOLEAN_FLAGS = new Set(['--apply', '--rollback', '--offline']);

export interface Output {
  line(value: unknown): void;
}
const stdout: Output = { line: (value) => console.log(JSON.stringify(value)) };

export function parseFlags(argv: string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    if (flags.has(flag)) throw new Error('invalid_arguments');
    if (BOOLEAN_FLAGS.has(flag)) flags.set(flag, '1');
    else if (VALUE_FLAGS.has(flag) && argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('--'))
      flags.set(flag, argv[(i += 1)]!);
    else throw new Error('invalid_arguments');
  }
  return flags;
}

export function planSummary(plan: MirrorPlan) {
  return {
    snapshotDigest: plan.snapshotDigest,
    planSha256: plan.digest,
    // On the room database the ack also covers the dry-run diff, so it is printed by the database dry run, not here.
    ack: plan.database === M9_ROOM_DATABASE ? null : applyAck(plan),
    batchId: batchIdOf(plan),
    database: plan.database,
    assetBase: plan.assetBase,
    counts: plan.counts,
    skippedFamilies: plan.skippedFamilies,
    productsWithoutProvenance: plan.withoutProvenance,
    errors: plan.errors,
  };
}

/** Returns the exit code; throws only machine codes (no row content, no connection strings). */
export async function run(
  argv: string[],
  env: Record<string, string | undefined>,
  out: Output = stdout,
): Promise<number> {
  const flags = parseFlags(argv);
  const snapshotDir = flags.get('--snapshot');
  if (!snapshotDir) throw new Error('snapshot_required');
  const apply = flags.has('--apply');
  const rollback = flags.has('--rollback');
  const offline = flags.has('--offline');
  if (offline && (apply || rollback)) throw new Error('invalid_arguments');
  if (flags.has('--batch') && !rollback) throw new Error('invalid_arguments');
  if (rollback && !/^m9-live-mirror-[a-f0-9]{12}$/.test(flags.get('--batch') ?? ''))
    throw new Error('batch_required');
  if (flags.has('--ack') && !apply) throw new Error('invalid_arguments');

  // Guards first: nothing is read or connected before the target is accepted.
  const target = resolveM9CatalogTarget(env, {
    database: flags.get('--target'),
    allowRoomDb: flags.get('--allow-room-db'),
  });
  const plan = buildPlan(await readSnapshot(snapshotDir), {
    database: target.database,
    assetBase: flags.get('--asset-base') ?? LIVE_ASSET_ORIGIN,
  });
  out.line({ mode: rollback ? 'rollback' : apply ? 'apply' : 'dry-run', ...planSummary(plan) });
  if (plan.errors.length) return 1;
  // A rollback names the batch of exactly this snapshot (its product list comes from the plan).
  if (rollback && flags.get('--batch') !== batchIdOf(plan)) throw new Error('batch_mismatch');
  if (offline) return 0;

  // The ack is checked before the first connection (an apply cannot run without the same dry-run having been read).
  if (apply && !rollback) {
    const ack = flags.get('--ack') ?? '';
    // Catalog copy: the ack is the plan digest and is checked here. Room database: it depends on the dry-run diff, so it is
    // checked inside applyPlan (same session, before any write); here only its shape.
    if (plan.database === M9_ROOM_DATABASE ? !/^[a-f0-9]{12}$/.test(ack) : ack !== applyAck(plan))
      throw new Error('mutation_ack_required');
    if (!/^[a-f0-9]{7,40}$/.test(flags.get('--tool-commit') ?? ''))
      throw new Error('tool_commit_required');
  }
  if (apply && rollback && !/^[a-f0-9]{12}$/.test(flags.get('--ack') ?? ''))
    throw new Error('mutation_ack_required');

  const client = await connect(target, !apply, out);
  if (!client) return 3;
  try {
    await assertLocalServer(client, target.serverAddr);
    if (rollback) return await runRollback(client, target, plan, flags, out);
    if (!apply) {
      const report = await dryRunReport(client, plan);
      out.line({
        dryRun: report,
        ...(plan.database === M9_ROOM_DATABASE && !report.blockers.length
          ? { ack: applyAck(plan, report) }
          : {}),
      });
      return report.blockers.length ? 1 : 0;
    }
    const result = await applyPlan(client, target, {
      plan,
      toolCommit: flags.get('--tool-commit')!,
      ack: flags.get('--ack'),
    });
    const verification = await verifyApplied(client, plan);
    out.line({ applied: result, verification });
    return Object.values(verification).some((n) => n !== 0) ? 1 : 0;
  } finally {
    await client.end();
  }
}

async function connect(
  target: ImportTarget,
  readOnly: boolean,
  out: Output,
): Promise<pg.Client | null> {
  try {
    return await connectTarget(target, { readOnly });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (error instanceof Error && error.message === 'unexpected_target') throw error;
    // Typically the database does not exist yet (before the wrapper's `create`/`migrate`): the offline plan above still stands.
    out.line({ db: 'unreachable', code: code ?? 'connect_failed', database: target.database });
    return null;
  }
}

async function runRollback(
  client: pg.Client,
  target: ImportTarget,
  plan: MirrorPlan,
  flags: Map<string, string>,
  out: Output,
) {
  const preview = await rollbackPreview(client, target, plan, flags.get('--batch')!);
  const { deletableProductIds: _ids, ...shown } = preview;
  void _ids;
  out.line({
    rollbackPreview: { ...shown, deletableProducts: preview.deletableProductIds.length },
  });
  if (!flags.has('--apply')) return preview.batchExists ? 0 : 1;
  if (flags.get('--ack') !== preview.ack) throw new Error('mutation_ack_required');
  out.line({ rolledBack: await applyRollback(client, target, preview) });
  return 0;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  run(process.argv.slice(2), process.env).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(`error: ${error instanceof Error ? error.message : 'failed'}`);
      process.exitCode = 1;
    },
  );
}
