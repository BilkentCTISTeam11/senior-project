import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseStrictJson } from '@keyif/catalog-manifest';
import { verifySeedInputs, planSeedImport } from '@keyif/catalog-manifest/seed-import';
import { resolveProfile } from './profile.js';
import { connectTarget } from './target.js';
import { snapshot, snapshotScope } from './snapshot.js';
import { changeStatus, rollback } from './rollback.js';
/** Operational stage/upload/public verifier is delivered in 05b-3, never bypassed here. */
export async function run(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  const [mode, ...args] = argv;
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!;
    if (!key.startsWith('--') || flags.has(key)) throw new Error('invalid_arguments');
    if (key === '--yes') flags.set(key, '1');
    else {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error('invalid_arguments');
      flags.set(key, value);
    }
  }
  if (!['snapshot', 'plan', 'apply', 'rollback', 'deactivate', 'reactivate'].includes(mode ?? ''))
    throw new Error('invalid_mode');
  const digest = flags.get('--plan-sha256');
  if (mode === 'apply') throw new Error('public_object_preflight_unavailable');
  const mutating = !['snapshot', 'plan'].includes(mode ?? '');
  const target = resolveProfile(env, flags.get('--profile') ?? '', {
    mutating,
    ack: flags.get('--ack'),
    planSha: digest,
  });
  const client = await connectTarget(target, { readOnly: !mutating });
  console.info(
    JSON.stringify({
      target: {
        database: target.database,
        schema: 'public',
        port: target.port,
        bucket: target.bucket,
      },
    }),
  );
  try {
    if (mode === 'snapshot') {
      console.log(JSON.stringify(await snapshot(client)));
      return 0;
    }
    if (mode === 'plan') {
      const dir = flags.get('--input');
      if (!dir) throw new Error('verified_inputs_required');
      const raw = await Promise.all(
        ['manifests', 'registry', 'report'].map((name) => readFile(`${dir}/${name}.json`)),
      );
      const verified = verifySeedInputs({ manifests: raw[0]!, registry: raw[1]!, report: raw[2]! });
      const formats = parseStrictJson(
        await readFile(`${dir}/image-formats.json`, 'utf8'),
      ) as Record<string, string>;
      const plan = planSeedImport({
        verified,
        imageFormats: formats,
        snapshot: await snapshot(client, false, snapshotScope(verified)),
      });
      console.log(JSON.stringify(plan));
      return plan.counts.BLOCK ? 2 : plan.counts.CONFLICT ? 3 : 0;
    }
    const mutation = {
      batchId: flags.get('--batch') ?? '',
      planSha256: digest ?? '',
      yes: flags.get('--yes') === '1',
      target,
    };
    if (mode === 'rollback') {
      const result = await rollback(client, mutation);
      console.log(JSON.stringify(result));
      // A partial rollback (referenced products kept) must not read as success in scripts.
      return result.retained.length ? 3 : 0;
    }
    console.log(
      JSON.stringify(
        await changeStatus(client, mutation, mode === 'deactivate' ? 'DEACTIVATE' : 'REACTIVATE'),
      ),
    );
    return 0;
  } finally {
    await client.end();
  }
}
const SAFE_FAILURES = new Set([
  'unexpected_target',
  'reference_scan_incomplete',
  'reference_scan_unsupported',
  'plan_stale',
  'plan_blocked',
  'mutation_ack_required',
  'batch_mismatch',
  'batch_rolled_back',
  'public_object_preflight_unavailable',
  'public_object_preflight_failed',
  'stage_required',
  'stage_mobile_mismatch',
  'invalid_arguments',
  'invalid_mode',
  'verified_inputs_required',
  'image_format_unsupported',
  'seed_not_admissible',
  'gate_recompute_mismatch',
  'mobile_pending_mismatch',
]);
export function cliFailure(error: unknown): { code: string; exitCode: number } {
  const message = error instanceof Error ? error.message : '';
  const code = SAFE_FAILURES.has(message)
    ? message
    : /^input_pin_mismatch:[a-z_]+$/.test(message)
      ? message
      : 'catalog_import_failed';
  return { code, exitCode: code === 'unexpected_target' ? 5 : code === 'plan_stale' ? 4 : 2 };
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
