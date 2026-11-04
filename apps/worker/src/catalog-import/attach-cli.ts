/**
 * CV2-05v-6c: the `--kind attach` side of the importer CLI (spec 9.4-9.7). `cli.ts` dispatches here as soon as it has parsed the flags,
 * so the seed path is untouched. Modes: `plan`, `upload`, `apply`, `report` (inputs from one scratch directory or a prepared
 * `deps.attachSet`) and the kill switch `deactivate | reactivate | rollback` (database only).
 */
import { planAttach, attachSummary, attachExitCode, applyAttach } from './attach.js';
import { attachKillSwitch, type AttachSwitchMode } from './attach-rollback.js';
import { buildAttachReport } from './attach-report.js';
import { assertAttachFixtureOverrides } from './attach-cv216.js';
import { loadAttachSet, type AttachDeps } from './attach-inputs.js';
import { publicVerifier } from './public-http.js';
import { resolveProfile } from './profile.js';
import { connectStore, connectTarget } from './target.js';
import { uploadObjects, type ConditionalMode } from './upload.js';

const ATTACH_MODES = ['plan', 'upload', 'apply', 'report', 'rollback', 'deactivate', 'reactivate'];
const SWITCH_MODES = ['rollback', 'deactivate', 'reactivate'];
const print = (value: unknown) => console.log(JSON.stringify(value));
const count = (text: string, min: number) => {
  if (!/^\d{1,6}$/.test(text) || Number(text) < min) throw new Error('invalid_arguments');
  return Number(text);
};

export async function runAttach(
  mode: string,
  flags: Map<string, string>,
  env: Record<string, string | undefined>,
  deps: AttachDeps,
): Promise<number> {
  if (!ATTACH_MODES.includes(mode)) throw new Error('invalid_arguments');
  const kill = SWITCH_MODES.includes(mode);
  // Flags that do not belong to the mode are refused, not ignored.
  if (flags.has('--purge-objects') || flags.has('--metadata') || flags.has('--assets'))
    throw new Error('invalid_arguments');
  if (flags.has('--max-chunks') && mode !== 'apply') throw new Error('invalid_arguments');
  if (flags.has('--wave') && (!kill || flags.has('--batch'))) throw new Error('invalid_arguments');
  if (flags.has('--batch') && !kill) throw new Error('invalid_arguments');
  if (flags.has('--sample') && mode !== 'report') throw new Error('invalid_arguments');
  if (flags.has('--after-canary') && mode !== 'apply') throw new Error('invalid_arguments');
  const afterCanary = flags.get('--after-canary');
  if (afterCanary !== undefined && !/^[a-f0-9-]{36}$/.test(afterCanary))
    throw new Error('invalid_arguments');
  const wave = flags.get('--wave');
  if (wave !== undefined && wave !== 'seeded' && wave !== 'new')
    throw new Error('invalid_arguments');
  const conditional = flags.get('--conditional') ?? 'if-none-match';
  if (conditional !== 'if-none-match' && conditional !== 'head-then-put')
    throw new Error('invalid_arguments');
  const maxChunks = flags.has('--max-chunks') ? count(flags.get('--max-chunks')!, 1) : undefined;

  const digest = flags.get('--plan-sha256');
  const mutating = !['plan', 'report'].includes(mode);
  // Inputs are read before any connection so a bad scratch set never opens one.
  let set = null as Awaited<ReturnType<typeof loadAttachSet>> | null;
  if (!kill) {
    if (deps.attachSet) set = deps.attachSet;
    else {
      const scratch = flags.get('--scratch');
      if (!scratch || !scratch.startsWith('/')) throw new Error('scratch_required');
      set = await loadAttachSet(scratch, deps, { needBytes: mode === 'upload' });
    }
  } else if (flags.has('--scratch')) throw new Error('invalid_arguments');
  // CV2-16a: a new attach run (not the committed wave-2 inputs) never writes into a leaf whose CV2-16 fixture type it would ignore.
  if (set && (mode === 'plan' || mode === 'apply')) assertAttachFixtureOverrides(set.base);
  const target = resolveProfile(env, flags.get('--profile') ?? '', {
    mutating,
    ack: flags.get('--ack'),
    planSha: digest ?? flags.get('--upload-plan-sha256'),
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
    if (kill) {
      const result = await attachKillSwitch(client, mode as AttachSwitchMode, {
        target,
        yes: flags.get('--yes') === '1',
        planSha256: digest ?? '',
        batchId: flags.get('--batch'),
        wave: wave as 'seeded' | 'new' | undefined,
        // one line per batch as it completes: a failure on batch k still leaves the record of batches 1..k-1
        onBatch: (batch) => print({ batch }),
      });
      print({
        summary: {
          batches: result.batches.length,
          halted: result.halted,
          cleared: result.cleared,
          stillHalted: result.stillHalted,
        },
      });
      // A partial rollback (a retained sibling) must not read as success in scripts.
      return result.batches.some(
        (b) => Array.isArray(b.result.retained) && b.result.retained.length,
      )
        ? 3
        : 0;
    }
    const base = set!.base;
    if (mode === 'plan') {
      const plan = await planAttach(client, base);
      print(attachSummary(plan));
      return attachExitCode(plan);
    }
    if (mode === 'report') {
      const plan = await planAttach(client, base);
      const report = await buildAttachReport(
        client,
        connectStore(target, env),
        target,
        plan,
        base,
        {
          sample: flags.has('--sample') ? count(flags.get('--sample')!, 0) : 0,
        },
      );
      print(report);
      return report.ok ? 0 : 2;
    }
    if (mode === 'upload') {
      if (!flags.get('--yes')) throw new Error('mutation_ack_required');
      const plan = await planAttach(client, base);
      if (flags.get('--upload-plan-sha256') !== plan.uploadPlanSha256)
        throw new Error('upload_plan_mismatch');
      print(
        await uploadObjects(connectStore(target, env), plan.uploadPlan, set!.bytesOf, {
          yes: true,
          mode: conditional as ConditionalMode,
        }),
      );
      return 0;
    }
    // apply
    const commit = flags.get('--tool-commit') ?? env.GIT_SHA ?? '';
    if (!/^[a-f0-9]{7,40}$/.test(commit)) throw new Error('tool_commit_required');
    const result = await applyAttach(client, {
      base,
      target,
      planSha256: digest ?? '',
      yes: flags.get('--yes') === '1',
      toolCommit: commit,
      staged: set!.staged,
      verifyPublicObject: publicVerifier(target.profile),
      maxChunks,
      afterCanary,
    });
    print(result);
    return 0;
  } finally {
    await client.end();
  }
}
