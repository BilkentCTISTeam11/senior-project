import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bulkAnchorListBytes, type VerifiedBulkImport } from '@keyif/catalog-manifest/bulk-import';
import { sha256 } from '@keyif/catalog-manifest';
import { run } from './cli.js';
import type { BulkSet } from './bulk-set.js';
import { bulkScenario, type BulkScenario } from '../../test/support/bulk-scenario.js';

let dir: string;
let scenario: BulkScenario;
let n = 0;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cv2-05f3-cli-'));
  scenario = await bulkScenario({ anchors: 5, perShard: 4 });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());
const set = () => ({ verified: scenario.verified as VerifiedBulkImport }) as unknown as BulkSet;
const scratch = (withBundle = true) => {
  const path = join(dir, `s${n++}`);
  mkdirSync(join(path, 'out'), { recursive: true });
  if (withBundle) scenario.write(join(path, 'bundle'));
  return path;
};
const lines = (spy: ReturnType<typeof vi.spyOn>) =>
  spy.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);
const fails = async (argv: string[], code: string, deps = {}) => {
  await expect(run(argv, {}, deps)).rejects.toThrow(code);
};

describe('verify and stage --kind bulk (offline)', () => {
  it('verify prints the anchor list sha and writes exactly those bytes as anchors.json, then checks the shards', async () => {
    const path = scratch(false);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await run(['verify', '--kind', 'bulk', '--scratch', path], {}, { bulkSet: set() })).toBe(
      0,
    );
    const [first] = lines(log);
    const bytes = bulkAnchorListBytes(scenario.verified);
    expect(readFileSync(join(path, 'out', 'anchors.json'), 'utf8')).toBe(bytes);
    expect(first).toMatchObject({ ok: true, anchors: 5, anchorsSha256: sha256(bytes) });
    expect(first).not.toHaveProperty('bundle');
    // a rerun with the same bytes is fine; a different file is refused and left alone
    expect(await run(['verify', '--kind', 'bulk', '--scratch', path], {}, { bulkSet: set() })).toBe(
      0,
    );
    writeFileSync(join(path, 'out', 'anchors.json'), 'edited\n');
    await fails(['verify', '--kind', 'bulk', '--scratch', path], 'anchors_exists_different', {
      bulkSet: set(),
    });
    expect(readFileSync(join(path, 'out', 'anchors.json'), 'utf8')).toBe('edited\n');
    // with the shards in place the same command also verifies them against the anchors
    const full = scratch(true);
    log.mockClear();
    expect(await run(['verify', '--kind', 'bulk', '--scratch', full], {}, { bulkSet: set() })).toBe(
      0,
    );
    expect(lines(log)[0]).toMatchObject({
      ok: true,
      bundle: { shards: scenario.shardCount, files: scenario.hashes.length },
    });
  });

  it('stage writes stage.json (canonical) and refuses a second run', async () => {
    const path = scratch();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await run(['stage', '--kind', 'bulk', '--scratch', path], {}, { bulkSet: set() })).toBe(
      0,
    );
    const out = lines(log)[0]!;
    expect(out).toMatchObject({ ok: true, records: 5 });
    expect(sha256(readFileSync(join(path, 'out', 'stage.json')))).toBe(out.stageSha256);
    await fails(['stage', '--kind', 'bulk', '--scratch', path], 'stage_exists', { bulkSet: set() });
  });

  it('refuses a profile, an ack, a missing or relative scratch directory and flags of other modes', async () => {
    const path = scratch();
    await fails(
      ['verify', '--kind', 'bulk', '--scratch', path, '--profile', 'live'],
      'invalid_arguments',
      { bulkSet: set() },
    );
    await fails(['stage', '--kind', 'bulk', '--scratch', path, '--yes'], 'invalid_arguments', {
      bulkSet: set(),
    });
    await fails(['verify', '--kind', 'bulk'], 'scratch_required');
    await fails(['verify', '--kind', 'bulk', '--scratch', 'relative'], 'scratch_required');
    for (const [mode, flag, value] of [
      ['plan', '--max-chunks', '1'],
      ['plan', '--after-canary', '11111111-1111-1111-1111-111111111111'],
      ['apply', '--sample', '3'],
      ['plan', '--chunk', '1'],
      ['plan', '--upload-plan-sha256', 'a'.repeat(64)],
      ['upload', '--sample', '3'],
      ['verify', '--chunk-products', '5'],
      ['plan', '--wave', '1'],
      ['plan', '--batch', '11111111-1111-1111-1111-111111111111'],
      ['plan', '--purge-objects', '1'],
      ['plan', '--assets', 'remote'],
      ['plan', '--metadata', 'embedded'],
    ] as const)
      await fails([mode, '--kind', 'bulk', '--scratch', path, flag, value], 'invalid_arguments');
    // numbers
    for (const bad of ['0', '501', 'x', '1.5'])
      await fails(
        ['plan', '--kind', 'bulk', '--scratch', path, '--chunk-products', bad],
        'invalid_arguments',
      );
    // a kill switch needs exactly one of --batch and --wave and takes no scratch directory
    await fails(['deactivate', '--kind', 'bulk'], 'invalid_arguments');
    await fails(['deactivate', '--kind', 'bulk', '--wave', '--batch', 'a'], 'invalid_arguments');
    await fails(['deactivate', '--kind', 'bulk', '--wave', '--scratch', path], 'invalid_arguments');
  });
});
