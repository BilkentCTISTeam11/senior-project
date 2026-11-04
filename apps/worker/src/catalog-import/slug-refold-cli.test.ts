import { describe, expect, it } from 'vitest';
import { cliFailure, run } from './cli.js';

/** CV2-17: argument and profile guards of `--kind slug-refold` (all refused before any connection). */
const env = {
  DATABASE_URL:
    'postgresql://keyif:keyif@localhost:5432/keyif_cv216_scratch_0badc0de?schema=public',
  CATALOG_IMPORT_SCRATCH_DB: 'keyif_cv216_scratch_0badc0de',
  S3_BUCKET: 'keyif-catalog',
  ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog',
};
const k = ['--kind', 'slug-refold', '--profile', 'scratch'];
const run_ = (argv: string[], e: Record<string, string | undefined> = env) =>
  run(argv, e).catch((x: Error) => x.message);
const RUN = '0b0e0f3c-9d1a-4c33-9b5e-1d2f3a4b5c6d';
const ROWS = 'ab'.repeat(32);

describe('refold-slugs CLI guards (CV2-17)', () => {
  it('needs a scope for plan/apply and refuses flags of other modes or kinds', async () => {
    expect(await run_(['plan', ...k])).toBe('invalid_arguments');
    expect(await run_(['plan', ...k, '--scope', 'all'])).toBe('invalid_arguments');
    expect(await run_(['plan', ...k, '--scope', 'vendor', '--run', RUN])).toBe('invalid_arguments');
    expect(await run_(['plan', ...k, '--scope', 'vendor', '--set', 'w1a'])).toBe(
      'invalid_arguments',
    );
    expect(await run_(['revert', '--kind', 'surface', '--profile', 'scratch'])).toBe(
      'invalid_arguments',
    );
    expect(await run_(['upload', ...k, '--scope', 'vendor'])).toBe('invalid_arguments');
    expect(await run_(['plan', ...k, '--scope', 'vendor', '--only', "x' OR 1=1"])).toBe(
      'invalid_arguments',
    );
  });
  it('revert needs run id + rows sha and the ack `<run>:<rows[:12]>`', async () => {
    expect(
      await run_([
        'revert',
        ...k,
        '--run',
        RUN,
        '--rows-sha256',
        ROWS,
        '--ack',
        ROWS.slice(0, 12),
        '--yes',
      ]),
    ).toBe('refold_ack_mismatch');
    expect(
      await run_([
        'revert',
        ...k,
        '--run',
        'nope',
        '--rows-sha256',
        ROWS,
        '--ack',
        `nope:${ROWS.slice(0, 12)}`,
        '--yes',
      ]),
    ).toBe('invalid_arguments');
  });
  it('refuses a non-scratch database name on the scratch profile and the live profile without its switch', async () => {
    expect(
      await run_(['plan', ...k, '--scope', 'vendor'], {
        ...env,
        CATALOG_IMPORT_SCRATCH_DB: 'keyif_catalog',
      }),
    ).toBe('unexpected_target');
    expect(
      await run_(['plan', '--kind', 'slug-refold', '--profile', 'live', '--scope', 'vendor']),
    ).toBe('unexpected_target');
  });
  it('maps slug_taken and plan_stale to exit 3 and 4', () => {
    expect(cliFailure(new Error('slug_taken'))).toEqual({ code: 'slug_taken', exitCode: 3 });
    expect(cliFailure(new Error('plan_stale'))).toEqual({ code: 'plan_stale', exitCode: 4 });
    expect(cliFailure(new Error('refold_ack_mismatch')).exitCode).toBe(2);
  });
});
