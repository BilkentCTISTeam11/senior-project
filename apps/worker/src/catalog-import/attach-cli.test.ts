import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cliFailure, run } from './cli.js';

const env = {
  DATABASE_URL: 'postgres://t:t@localhost:5432/keyif_catalog_e2e',
  S3_BUCKET: 'keyif-catalog',
  ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog',
};
const attach = (...args: string[]) => run([...args, '--kind', 'attach'], env, {});

/** Every refusal below happens before a connection (or any file) is opened: the environment has no reachable database. */
describe('--kind attach: flag validation', () => {
  it('only the known kinds', async () => {
    await expect(run(['plan', '--kind', 'other', '--profile', 'e2e'], env)).rejects.toThrow(
      'invalid_arguments',
    );
    await expect(run(['plan', '--kind'], env)).rejects.toThrow('invalid_arguments');
    await expect(run(['plan', '--kind', 'attach', '--kind', 'attach'], env)).rejects.toThrow(
      'invalid_arguments',
    );
  });
  it('--max-chunks and --wave belong to the attach kind only', async () => {
    await expect(run(['apply', '--max-chunks', '1', '--profile', 'e2e'], env)).rejects.toThrow(
      'invalid_arguments',
    );
    await expect(run(['deactivate', '--wave', 'new', '--profile', 'e2e'], env)).rejects.toThrow(
      'invalid_arguments',
    );
    await expect(run(['deactivate', '--kind', 'seed', '--wave', 'new'], env)).rejects.toThrow(
      'invalid_arguments',
    );
  });
  it('modes the attach path does not have are refused (stage, generate, verify, snapshot, probe, local-seed, cleanup)', async () => {
    for (const mode of [
      'stage',
      'generate',
      'verify',
      'snapshot',
      'probe',
      'local-seed',
      'cleanup-demo-objects',
    ])
      await expect(attach(mode, '--profile', 'e2e')).rejects.toThrow('invalid_arguments');
  });
  it.each([
    ['--max-chunks outside apply', ['plan', '--max-chunks', '1', '--scratch', '/x']],
    ['--max-chunks 0', ['apply', '--max-chunks', '0', '--scratch', '/x']],
    ['--max-chunks not a number', ['apply', '--max-chunks', 'two', '--scratch', '/x']],
    ['--wave on a plan', ['plan', '--wave', 'new', '--scratch', '/x']],
    ['--wave with --batch', ['deactivate', '--wave', 'new', '--batch', 'b']],
    ['an unknown wave', ['deactivate', '--wave', 'both']],
    ['--batch on a plan', ['plan', '--batch', 'b', '--scratch', '/x']],
    ['--sample outside report', ['plan', '--sample', '5', '--scratch', '/x']],
    ['--purge-objects', ['rollback', '--purge-objects']],
    [
      '--after-canary outside apply',
      ['plan', '--after-canary', '11111111-1111-1111-1111-111111111111', '--scratch', '/x'],
    ],
    ['a bad --after-canary', ['apply', '--after-canary', 'nope', '--scratch', '/x']],
    ['--metadata embedded', ['plan', '--metadata', 'embedded']],
    ['--scratch on the kill switch', ['rollback', '--scratch', '/x']],
    ['a bad --conditional', ['upload', '--conditional', 'sometimes', '--scratch', '/x']],
  ])('refuses %s', async (_name, args) => {
    await expect(attach(...(args as string[]), '--profile', 'e2e')).rejects.toThrow(
      'invalid_arguments',
    );
  });
  it('the input modes need an absolute --scratch (or a prepared set) before any connection', async () => {
    await expect(attach('plan', '--profile', 'e2e')).rejects.toThrow('scratch_required');
    await expect(attach('apply', '--profile', 'e2e', '--scratch', 'relative')).rejects.toThrow(
      'scratch_required',
    );
  });
  it('the pins are fail-closed: with no reviewed pin yet, a complete scratch set is refused as bulk_pins_unset', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attach-cli-'));
    try {
      mkdirSync(join(dir, 'in'));
      for (const f of [
        'manifests',
        'registry',
        'report',
        'sibling_of_seeded',
        'selection-r4-bulk',
        'selection-r4-families',
        'variant-labels-r1',
      ])
        writeFileSync(join(dir, 'in', `${f}.json`), '{}');
      await expect(attach('plan', '--profile', 'e2e', '--scratch', dir)).rejects.toThrow(
        'bulk_pins_unset',
        'no_matching_batches',
        'canary_required',
        'canary_unacknowledged',
        'attach_halted',
      );
      await expect(attach('upload', '--profile', 'e2e', '--scratch', dir, '--yes')).rejects.toThrow(
        'bulk_pins_unset',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('the target is still pinned: a live write needs the digest, the ack and CATALOG_IMPORT_LIVE', async () => {
    await expect(attach('rollback', '--profile', 'live', '--yes')).rejects.toThrow(
      'unexpected_target',
    );
    await expect(attach('rollback', '--profile', 'nonsense', '--yes')).rejects.toThrow(
      'unexpected_target',
    );
  });
});

describe('failure codes of the attach path', () => {
  it('maps the attach-specific codes and keeps scrubbing everything else', () => {
    expect(cliFailure(new Error('plan_conflict'))).toEqual({ code: 'plan_conflict', exitCode: 3 });
    expect(cliFailure(new Error('plan_blocked'))).toEqual({ code: 'plan_blocked', exitCode: 2 });
    expect(cliFailure(new Error('plan_stale'))).toEqual({ code: 'plan_stale', exitCode: 4 });
    // the importer's own bounded waits keep a stable code (the generic scrub would hide them)
    expect(
      cliFailure(
        Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' }),
      ),
    ).toEqual({ code: 'lock_timeout', exitCode: 2 });
    expect(cliFailure(Object.assign(new Error('x'), { code: '57014' }))).toEqual({
      code: 'statement_timeout',
      exitCode: 2,
    });
    for (const code of [
      'bulk_pins_unset',
      'public_object_preflight_failed',
      'attach_rollback_zero_member_family',
      'attach_member_source_missing',
      'anchor_mismatch:abo:family:00000000000000000000000000000001',
      'labels_invalid',
      'stage_required',
      'upload_plan_mismatch',
      'batch_mismatch',
    ])
      expect(cliFailure(new Error(code)).code).toBe(code);
    expect(cliFailure(new Error('select * from products where 1')).code).toBe(
      'catalog_import_failed',
    );
  });
});
