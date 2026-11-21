import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cliFailure, run } from './cli.js';
import { REHEARSAL_KINDS, assertRehearsalInvocation } from './profile.js';
import { verifiedOpeningScenario } from '../catalog/testing/opening-fixtures.js';

/** CV2-16g1a: argument rules of `--delta openings` and its fail-closed pins. All of these stop before any connection is opened. */
const fail = async (argv: string[], deps = {}) => {
  try {
    await run(argv, {}, deps);
  } catch (error) {
    return cliFailure(error).code;
  }
  return 'no error';
};
const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

describe('catalog-import --delta openings (arguments)', () => {
  it('keeps plain seed refusing --wave / --max-chunks, and refuses delta flags outside apply --delta openings', async () => {
    expect(await fail(['plan', '--kind', 'seed', '--wave'])).toBe('invalid_arguments');
    expect(await fail(['apply', '--kind', 'seed', '--max-chunks', '2'])).toBe('invalid_arguments');
    for (const flag of [['--hidden'], ['--only', 'kapi-duz-mese-86'], ['--after-canary', 'b1']])
      expect(await fail(['apply', '--kind', 'seed', '--scratch', '/tmp/x', ...flag])).toBe(
        'invalid_arguments',
      );
    expect(await fail(['plan', '--delta', 'openings', '--delta-dir', '/tmp/x', '--hidden'])).toBe(
      'invalid_arguments',
    );
    expect(await fail(['plan', '--delta', 'other', '--delta-dir', '/tmp/x'])).toBe(
      'invalid_arguments',
    );
    expect(await fail(['plan', '--kind', 'bulk', '--delta', 'openings'])).toBe('invalid_arguments');
    expect(
      await fail([
        'plan',
        '--delta',
        'openings',
        '--delta-dir',
        '/tmp/x',
        '--metadata',
        'embedded',
      ]),
    ).toBe('invalid_arguments');
    expect(
      await fail(['plan', '--delta', 'openings', '--delta-dir', '/tmp/x', '--scratch', '/tmp/y']),
    ).toBe('invalid_arguments');
    expect(
      await fail(['apply', '--delta', 'openings', '--delta-dir', '/tmp/x', '--only', 'a,a']),
    ).toBe('invalid_arguments');
    expect(
      await fail([
        'apply',
        '--delta',
        'openings',
        '--delta-dir',
        '/tmp/x',
        '--only',
        'kapi-duz-mese-86',
        '--after-canary',
        'b1',
      ]),
    ).toBe('invalid_arguments');
    expect(await fail(['plan', '--delta', 'openings'])).toBe('scratch_required');
  });

  it('refuses non-frozen data against the committed pins (no opening_delta_unpinned any more)', async () => {
    const { out, input } = await verifiedOpeningScenario();
    const dir = await mkdtemp(join(tmpdir(), 'opening-delta-'));
    dirs.push(dir);
    await mkdir(join(dir, 'objects'));
    await writeFile(join(dir, 'openings-manifest.json'), out.files.manifest);
    await writeFile(join(dir, 'openings-selection.json'), out.files.selection);
    await writeFile(join(dir, 'openings-freeze-report.json'), out.files.freezeReport);
    await writeFile(join(dir, 'opening-sources-g1a.json'), input.openingsBytes);
    await writeFile(join(dir, 'fix-openings-receipts.json'), input.receiptsBytes);
    expect(await fail(['plan', '--delta', 'openings', '--delta-dir', dir])).toMatch(
      /^input_pin_mismatch:/,
    );
  });
});

describe('CV2-16g1a rehearsal kind', () => {
  it('the delta is rehearsed under its own kind; a plain seed rehearsal stays refused', () => {
    expect(REHEARSAL_KINDS).toContain('opening-delta');
    expect(REHEARSAL_KINDS).not.toContain('seed');
    expect(() =>
      assertRehearsalInvocation('live-rehearsal', 'apply', 'opening-delta', ['--hidden']),
    ).not.toThrow();
    expect(() => assertRehearsalInvocation('live-rehearsal', 'apply', 'seed', [])).toThrow(
      'unexpected_target',
    );
    expect(() =>
      assertRehearsalInvocation('live-rehearsal', 'upload', 'opening-delta', []),
    ).toThrow('unexpected_target');
  });
});

describe('CV2-16g1a live apply shape (importer side)', () => {
  const base = ['apply', '--delta', 'openings', '--delta-dir', '/tmp/x', '--profile', 'live'];
  it.each([
    ['without --hidden', ['--only', 'kapi-duz-mese-86']],
    ['with neither --only nor --after-canary', ['--hidden']],
    ['with a --only that is not the canary', ['--hidden', '--only', 'kapi-duz-mese-76']],
    ['with the canary and another id', ['--hidden', '--only', 'kapi-duz-mese-86,kapi-duz-mese-76']],
  ])('refuses %s', async (_name, extra) => {
    expect(await fail([...base, ...extra])).toBe('invalid_arguments');
  });
  it('lets the canary and the after-canary shapes through to the next check (the missing delta files)', async () => {
    for (const extra of [
      ['--hidden', '--only', 'kapi-duz-mese-86'],
      ['--hidden', '--after-canary', 'b1'],
    ])
      expect(await fail([...base, ...extra])).not.toBe('invalid_arguments');
  });
});

describe('CV2-16g3a --set (importer side)', () => {
  const base = ['apply', '--delta', 'openings', '--delta-dir', '/tmp/x', '--profile', 'live'];
  const g3a = 'perde-santuk-tul-ekru-200';
  it('refuses an unknown set, and --set without --delta or on a non-seed kind', async () => {
    expect(
      await fail(['plan', '--delta', 'openings', '--delta-dir', '/tmp/x', '--set', 'g2']),
    ).toBe('invalid_arguments');
    expect(await fail(['plan', '--kind', 'seed', '--scratch', '/tmp/x', '--set', 'g3a'])).toBe(
      'invalid_arguments',
    );
    expect(await fail(['plan', '--kind', 'bulk', '--scratch', '/tmp/x', '--set', 'g3a'])).toBe(
      'invalid_arguments',
    );
  });
  it.each([
    ['the g1a canary under g3a', ['--set', 'g3a', '--hidden', '--only', 'kapi-duz-mese-86']],
    ['another g3a width', ['--set', 'g3a', '--hidden', '--only', 'perde-santuk-tul-ekru-140']],
    [
      'the g3a canary plus another id',
      ['--set', 'g3a', '--hidden', '--only', `${g3a},perde-santuk-tul-ekru-140`],
    ],
    ['the g3a canary under g1a', ['--set', 'g1a', '--hidden', '--only', g3a]],
    ['the g3a canary without --hidden', ['--set', 'g3a', '--only', g3a]],
    ['neither --only nor --after-canary', ['--set', 'g3a', '--hidden']],
  ])('refuses %s', async (_name, extra) => {
    expect(await fail([...base, ...extra])).toBe('invalid_arguments');
  });
  it('lets the g3a canary and after-canary shapes through to the next check, which stops closed on the unpinned g3a set', async () => {
    for (const extra of [
      ['--set', 'g3a', '--hidden', '--only', g3a],
      ['--set', 'g3a', '--hidden', '--after-canary', 'b1'],
    ])
      expect(await fail([...base, ...extra])).not.toBe('invalid_arguments');
  });
  it('verifies against the g3a pins (filled) and refuses non-frozen data', async () => {
    const { out, input } = await verifiedOpeningScenario({}, 'g3a');
    const dir = await mkdtemp(join(tmpdir(), 'opening-delta-g3a-'));
    dirs.push(dir);
    await mkdir(join(dir, 'objects'));
    await writeFile(join(dir, 'openings-manifest.json'), out.files.manifest);
    await writeFile(join(dir, 'openings-selection.json'), out.files.selection);
    await writeFile(join(dir, 'openings-freeze-report.json'), out.files.freezeReport);
    await writeFile(join(dir, 'opening-sources-g3a.json'), input.openingsBytes);
    await writeFile(join(dir, 'fix-openings-receipts.json'), input.receiptsBytes);
    expect(await fail(['plan', '--delta', 'openings', '--delta-dir', dir, '--set', 'g3a'])).toMatch(
      /^input_pin_mismatch:/,
    );
    // the same directory under the default set reads the g1a sources file, which is absent
    expect(await fail(['plan', '--delta', 'openings', '--delta-dir', dir])).not.toBe(
      'opening_delta_unpinned',
    );
  });
});

describe('CV2-16g2a --set g2a (importer side)', () => {
  const base = ['apply', '--delta', 'openings', '--delta-dir', '/tmp/x', '--profile', 'live'];
  const g2a = 'pencere-vasistas-beyaz-90x120';
  it.each([
    ['the g1a canary under g2a', ['--set', 'g2a', '--hidden', '--only', 'kapi-duz-mese-86']],
    [
      'the g3a canary under g2a',
      ['--set', 'g2a', '--hidden', '--only', 'perde-santuk-tul-ekru-200'],
    ],
    ['another g2a size', ['--set', 'g2a', '--hidden', '--only', 'pencere-vasistas-beyaz-60x120']],
    [
      'the g2a canary plus another id',
      ['--set', 'g2a', '--hidden', '--only', `${g2a},kapi-balkon-beyaz-90x220`],
    ],
    ['the g2a canary under g1a', ['--set', 'g1a', '--hidden', '--only', g2a]],
    ['the g2a canary without --hidden', ['--set', 'g2a', '--only', g2a]],
    ['neither --only nor --after-canary', ['--set', 'g2a', '--hidden']],
  ])('refuses %s', async (_name, extra) => {
    expect(await fail([...base, ...extra])).toBe('invalid_arguments');
  });
  it('lets the g2a canary and after-canary shapes through to the next check, which stops closed on the (filled) g2a pins', async () => {
    for (const extra of [
      ['--set', 'g2a', '--hidden', '--only', g2a],
      ['--set', 'g2a', '--hidden', '--after-canary', 'b1'],
    ])
      expect(await fail([...base, ...extra])).not.toBe('invalid_arguments');
  });
  it('reads the g2a sources file and refuses non-frozen data against the g2a pins', async () => {
    const { out, input } = await verifiedOpeningScenario({}, 'g2a');
    const dir = await mkdtemp(join(tmpdir(), 'opening-delta-g2a-'));
    dirs.push(dir);
    await mkdir(join(dir, 'objects'));
    await writeFile(join(dir, 'openings-manifest.json'), out.files.manifest);
    await writeFile(join(dir, 'openings-selection.json'), out.files.selection);
    await writeFile(join(dir, 'openings-freeze-report.json'), out.files.freezeReport);
    await writeFile(join(dir, 'opening-sources-g2a.json'), input.openingsBytes);
    await writeFile(join(dir, 'fix-openings-receipts.json'), input.receiptsBytes);
    expect(await fail(['plan', '--delta', 'openings', '--delta-dir', dir, '--set', 'g2a'])).toMatch(
      /^input_pin_mismatch:/,
    );
  });
});

describe('CV2-16g1b --set g1b (importer side)', () => {
  const base = ['apply', '--delta', 'openings', '--delta-dir', '/tmp/x', '--profile', 'live'];
  const g1b = 'kapi-barn-lake-90';
  it.each([
    ['the g1a canary under g1b', ['--set', 'g1b', '--hidden', '--only', 'kapi-duz-mese-86']],
    [
      'the g2a canary under g1b',
      ['--set', 'g1b', '--hidden', '--only', 'pencere-vasistas-beyaz-90x120'],
    ],
    ['another g1b size', ['--set', 'g1b', '--hidden', '--only', 'kapi-barn-lake-80']],
    [
      'the g1b canary plus another id',
      ['--set', 'g1b', '--hidden', '--only', `${g1b},kapi-cep-lake-90`],
    ],
    ['the g1b canary under g2a', ['--set', 'g2a', '--hidden', '--only', g1b]],
    ['the g1b canary without --hidden', ['--set', 'g1b', '--only', g1b]],
    ['neither --only nor --after-canary', ['--set', 'g1b', '--hidden']],
  ])('refuses %s', async (_name, extra) => {
    expect(await fail([...base, ...extra])).toBe('invalid_arguments');
  });
  it('lets the g1b canary and after-canary shapes through to the next check, which stops closed on the filled g1b pins for non-frozen data', async () => {
    for (const extra of [
      ['--set', 'g1b', '--hidden', '--only', g1b],
      ['--set', 'g1b', '--hidden', '--after-canary', 'b1'],
    ])
      expect(await fail([...base, ...extra])).not.toBe('invalid_arguments');
  });
  it('reads the g1b sources file and refuses non-frozen data against the filled pins (input_pin_mismatch)', async () => {
    const { out, input } = await verifiedOpeningScenario({}, 'g1b');
    const dir = await mkdtemp(join(tmpdir(), 'opening-delta-g1b-'));
    dirs.push(dir);
    await mkdir(join(dir, 'objects'));
    await writeFile(join(dir, 'openings-manifest.json'), out.files.manifest);
    await writeFile(join(dir, 'openings-selection.json'), out.files.selection);
    await writeFile(join(dir, 'openings-freeze-report.json'), out.files.freezeReport);
    await writeFile(join(dir, 'opening-sources-g1b.json'), input.openingsBytes);
    await writeFile(join(dir, 'fix-openings-receipts.json'), input.receiptsBytes);
    expect(await fail(['plan', '--delta', 'openings', '--delta-dir', dir, '--set', 'g1b'])).toMatch(
      /^input_pin_mismatch:/,
    );
  });
});
