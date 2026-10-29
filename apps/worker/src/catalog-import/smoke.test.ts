import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderSmokeFixture } from '../../test/support/smoke-fixture-source.js';
import { cliFailure, run } from './cli.js';
import { selfCheck, smoke } from './smoke.js';

const FIXTURE = resolve(__dirname, 'testing/smoke-fixture.ts');

describe('CV2-05h in-image checks', () => {
  afterEach(() => vi.restoreAllMocks());

  it('the committed smoke fixture equals the generator output', async () => {
    expect(readFileSync(FIXTURE, 'utf8')).toBe(await renderSmokeFixture(FIXTURE));
  });

  it('smoke passes on the synthetic fixture and says so with stable facts only', () => {
    const result = smoke();
    expect(result).toMatchObject({ ok: true, mode: 'smoke', records: 3, plan: { objects: 12 } });
    expect(result.plan.counts).toEqual({ CREATE: 3, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(Object.values(result.checks).every(Boolean)).toBe(true);
    expect(Object.keys(result.checks)).toEqual(
      expect.arrayContaining([
        'flipped_byte_refused',
        'real_pins_refuse_synthetic_inputs',
        'live_refuses_non_compose_host',
        'live_refuses_wrong_ack',
      ]),
    );
    expect(JSON.stringify(result)).not.toMatch(/smoke:smoke|postgres:|https?:\/\//);
  });

  it('self-check proves the embedded data against the real pins and prints the upload plan digest', () => {
    const result = selfCheck({ GIT_SHA: 'abcdef123456' });
    expect(result).toMatchObject({
      ok: true,
      mode: 'self-check',
      gitSha: 'abcdef123456',
      records: 267,
      objects: 1068,
    });
    expect(result.uploadPlanSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(selfCheck({ GIT_SHA: 'not a sha' }).gitSha).toBeNull();
    expect(selfCheck({}).gitSha).toBeNull();
  });

  it('the CLI runs both without a scratch directory and refuses other combinations', async () => {
    const out: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => void out.push(line));
    expect(await run(['verify', '--smoke'], {})).toBe(0);
    expect(await run(['verify', '--self-check'], { GIT_SHA: 'abcdef123456' })).toBe(0);
    expect(out.map((l) => JSON.parse(l).mode)).toEqual(['smoke', 'self-check']);
    for (const argv of [
      ['verify', '--smoke', '--self-check'],
      ['verify', '--smoke', '--scratch', '/x'],
      ['plan', '--smoke'],
    ])
      await expect(run(argv, {})).rejects.toThrow('invalid_arguments');
    expect(cliFailure(new Error('seed_smoke_failed:flipped_byte_refused')).code).toBe(
      'seed_smoke_failed:flipped_byte_refused',
    );
  });
});
