/**
 * CV2-17: the `--kind slug-refold` side of the importer CLI (`refold-slugs`, spec §5.1/§6). `cli.ts` dispatches here as soon as it has
 * parsed the flags, so every other kind is untouched.
 *
 *   plan    --scope importer|vendor [--only KEY|ID]                                   read-only
 *   apply   --scope importer|vendor [--only KEY|ID] --plan-sha256 SHA --ack SHA[:12] --yes
 *   revert  --run RUN_ID --rows-sha256 SHA --ack RUN_ID:SHA[:12] --yes
 */
import { resolveProfile } from './profile.js';
import {
  applyRefold,
  planRefold,
  refoldExitCode,
  refoldSummary,
  revertRefold,
} from './slug-refold.js';
import { connectTarget } from './target.js';

export const SLUG_REFOLD_MODES = ['plan', 'apply', 'revert'];
const ALLOWED = new Set([
  '--kind',
  '--profile',
  '--scope',
  '--only',
  '--plan-sha256',
  '--ack',
  '--yes',
  '--run',
  '--rows-sha256',
  '--tool-commit',
]);
const print = (value: unknown) => console.log(JSON.stringify(value));

export async function runSlugRefold(
  mode: string,
  flags: Map<string, string>,
  env: Record<string, string | undefined>,
): Promise<number> {
  if (!SLUG_REFOLD_MODES.includes(mode)) throw new Error('invalid_arguments');
  for (const key of flags.keys()) if (!ALLOWED.has(key)) throw new Error('invalid_arguments');
  const only = (flag: string, ...modes: string[]) => {
    if (flags.has(flag) && !modes.includes(mode)) throw new Error('invalid_arguments');
  };
  only('--scope', 'plan', 'apply');
  only('--only', 'plan', 'apply');
  only('--plan-sha256', 'apply');
  only('--run', 'revert');
  only('--rows-sha256', 'revert');
  only('--tool-commit', 'apply');
  only('--yes', 'apply', 'revert');
  only('--ack', 'apply', 'revert');

  if (mode === 'revert') {
    const runId = flags.get('--run') ?? '';
    const rows = flags.get('--rows-sha256') ?? '';
    const ack = flags.get('--ack') ?? '';
    if (!/^[a-f0-9-]{36}$/.test(runId) || !/^[a-f0-9]{64}$/.test(rows))
      throw new Error('invalid_arguments');
    // §9 B1: the revert ack is `<run_id>:<rows_sha256[:12]>`.
    if (ack !== `${runId}:${rows.slice(0, 12)}`) throw new Error('refold_ack_mismatch');
    const target = resolveProfile(env, flags.get('--profile') ?? '', {
      mutating: true,
      ack: rows.slice(0, 12),
      planSha: rows,
    });
    print({ target: { database: target.database, schema: 'public', port: target.port } });
    const client = await connectTarget(target);
    try {
      const result = await revertRefold(client, {
        runId,
        rowsSha256: rows,
        yes: flags.get('--yes') === '1',
        target,
      });
      print(result);
      return result.skipped.length ? 3 : 0;
    } finally {
      await client.end();
    }
  }

  const scope = flags.get('--scope');
  if (scope !== 'importer' && scope !== 'vendor') throw new Error('invalid_arguments');
  const onlyValue = flags.get('--only') ?? null;
  if (onlyValue !== null && !/^[A-Za-z0-9:._-]{1,200}$/.test(onlyValue))
    throw new Error('invalid_arguments');
  const digest = flags.get('--plan-sha256');
  const mutating = mode === 'apply';
  const target = resolveProfile(env, flags.get('--profile') ?? '', {
    mutating,
    ack: flags.get('--ack'),
    planSha: digest,
  });
  print({ target: { database: target.database, schema: 'public', port: target.port } });
  const client = await connectTarget(target, { readOnly: !mutating });
  try {
    if (mode === 'plan') {
      const plan = await planRefold(client, scope, onlyValue);
      print(refoldSummary(plan));
      return refoldExitCode(plan);
    }
    // §6: on a local profile `--ack` must still equal the digest prefix (the live profile checks it in resolveProfile too).
    if (!digest || flags.get('--ack') !== digest.slice(0, 12))
      throw new Error('mutation_ack_required');
    const commit = flags.get('--tool-commit') ?? env.GIT_SHA ?? '';
    if (!/^[a-f0-9]{7,40}$/.test(commit)) throw new Error('tool_commit_required');
    const result = await applyRefold(client, {
      scope,
      only: onlyValue,
      planSha256: digest,
      yes: flags.get('--yes') === '1',
      toolCommit: commit,
      target,
    });
    print(result);
    return 0;
  } finally {
    await client.end();
  }
}
