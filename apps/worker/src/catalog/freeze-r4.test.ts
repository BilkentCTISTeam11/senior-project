import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256, stableJson } from '@keyif/catalog-manifest';
import { nodeIo, runFreezeR4, type FreezeDeps, type FreezeIo } from './freeze-r4.js';
import { bulkImportScenario } from '../../../../packages/catalog-manifest/src/testing/bulk-import-synthetic';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'cv2-05f2d-'));
  dirs.push(dir);
  return dir;
};

const sc = bulkImportScenario();
const deps: FreezeDeps = { pins: sc.freezePins, data: sc.data, importPins: sc.pins };

/** The scp'd input directory of a freeze: run-1b files and the sibling list. */
function inputs() {
  const dir = tmp();
  const files = {
    report: join(dir, 'report.json'),
    manifests: join(dir, 'manifests.json'),
    registry: join(dir, 'registry.json'),
    sibling: join(dir, 'sibling_of_seeded.json'),
  };
  writeFileSync(files.report, sc.run1.bytes.report);
  writeFileSync(files.manifests, sc.run1.bytes.manifests);
  writeFileSync(files.registry, sc.run1.bytes.registry);
  writeFileSync(files.sibling, sc.bytes.siblingOfSeeded);
  const flags = [
    '--report',
    files.report,
    '--report-sha256',
    sha256(sc.run1.bytes.report),
    '--manifests',
    files.manifests,
    '--manifests-sha256',
    sha256(sc.run1.bytes.manifests),
    '--registry',
    files.registry,
    '--registry-sha256',
    sha256(sc.run1.bytes.registry),
    '--sibling-of-seeded',
    files.sibling,
  ];
  return { dir, files, flags };
}
/** A recording io: real files, every create and line of output observed. */
function recording() {
  const created: string[] = [];
  const lines: string[] = [];
  const io: FreezeIo = {
    ...nodeIo,
    create: (path, bytes) => {
      created.push(path);
      nodeIo.create(path, bytes);
    },
    out: (line) => void lines.push(line),
  };
  return { io, created, lines };
}
const run = (argv: string[], io: FreezeIo = nodeIo) => runFreezeR4(argv, io, deps);
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  return 'did_not_throw';
};
const released = [
  '--expect-bulk-sha256',
  sha256(sc.bytes.selectionR4Bulk),
  '--expect-families-sha256',
  sha256(sc.bytes.selectionR4Families),
];

describe('freeze-r4 wrapper (CV2-05f2d-2)', () => {
  it('print runs every check, prints the summary and writes nothing', () => {
    const { dir, flags } = inputs();
    const before = readdirSync(dir).sort();
    const { io, created, lines } = recording();
    run(['print', ...flags], io);
    expect(created).toEqual([]);
    expect(readdirSync(dir).sort()).toEqual(before);
    const summary = JSON.parse(lines.join('\n'));
    expect(summary.files).toMatchObject({
      bulkSha256: sha256(sc.bytes.selectionR4Bulk),
      familiesSha256: sha256(sc.bytes.selectionR4Families),
    });
    expect(summary.counts.newAnchors.actual).toBe(2);
    expect(lines.join('\n')).toBe(stableJson(summary).trim());
  });

  it('write refuses without --expect-*-sha256, and with shas that are not the released ones', () => {
    const { dir, flags } = inputs();
    const out = join(dir, 'out');
    expect(code(() => run(['write', ...flags, '--out-dir', out]))).toBe('missing_cli_flag');
    expect(
      code(() => run(['write', ...flags, '--out-dir', out, '--expect-bulk-sha256', sha256('x')])),
    ).toBe('missing_cli_flag');
    const wrong = [
      '--expect-bulk-sha256',
      sha256('another file'),
      '--expect-families-sha256',
      sha256(sc.bytes.selectionR4Families),
    ];
    expect(code(() => run(['write', ...flags, '--out-dir', out, ...wrong]))).toBe(
      'r4_expected_sha_mismatch',
    );
    expect(readdirSync(dir)).not.toContain('out');
  });

  it('write puts the two files and the summary in a new directory; a rerun is a no-op', () => {
    const { dir, flags } = inputs();
    const out = join(dir, 'out');
    const first = recording();
    run(['write', ...flags, '--out-dir', out, ...released], first.io);
    expect(readdirSync(out).sort()).toEqual([
      'r4-freeze-summary.json',
      'selection-r4-bulk.json',
      'selection-r4-families.json',
    ]);
    expect(readFileSync(join(out, 'selection-r4-bulk.json')).equals(sc.bytes.selectionR4Bulk)).toBe(
      true,
    );
    expect(
      readFileSync(join(out, 'selection-r4-families.json')).equals(sc.bytes.selectionR4Families),
    ).toBe(true);
    expect(first.created).toHaveLength(3);
    const again = recording();
    run(['write', ...flags, '--out-dir', out, ...released], again.io);
    expect(again.created).toEqual([]);
    expect(JSON.parse(again.lines[0]!)).toMatchObject({ unchanged: 3, written: [] });
  });

  it('write never overwrites other bytes and writes nothing else then', () => {
    const { dir, flags } = inputs();
    const out = join(dir, 'out');
    writeFileSync(join(dir, 'placeholder'), 'x');
    const first = recording();
    run(['write', ...flags, '--out-dir', out, ...released], first.io);
    const target = join(out, 'selection-r4-families.json');
    writeFileSync(target, 'tampered\n');
    rmSync(join(out, 'selection-r4-bulk.json'));
    const second = recording();
    expect(code(() => run(['write', ...flags, '--out-dir', out, ...released], second.io))).toBe(
      `r4_output_exists_with_other_bytes:${target}`,
    );
    expect(second.created).toEqual([]);
    expect(readdirSync(out)).not.toContain('selection-r4-bulk.json');
    expect(readFileSync(target, 'utf8')).toBe('tampered\n');
  });

  it('flag errors: unknown mode, missing, repeated, unknown and valueless flags', () => {
    const { flags } = inputs();
    expect(code(() => run([]))).toBe('invalid_cli_mode');
    expect(code(() => run(['freeze', ...flags]))).toBe('invalid_cli_mode');
    expect(code(() => run(['print', ...flags.slice(2)]))).toBe('missing_cli_flag');
    expect(code(() => run(['print', ...flags, '--report', 'again']))).toBe('invalid_cli_flag');
    expect(code(() => run(['print', ...flags, '--bogus', 'x']))).toBe('invalid_cli_flag');
    expect(code(() => run(['print', ...flags, '--r3-cite-path']))).toBe('invalid_cli_flag');
    expect(code(() => run(['print', ...flags, '--out-dir', 'x']))).toBe('invalid_cli_flag');
  });

  it('a wrong transport sha flag stops before anything is derived', () => {
    const { flags } = inputs();
    for (const flag of ['--report-sha256', '--manifests-sha256', '--registry-sha256']) {
      const copy = [...flags];
      copy[copy.indexOf(flag) + 1] = sha256('not this file');
      expect(
        code(() => run(['print', ...copy])),
        flag,
      ).toBe(`r4_input_sha_mismatch:${flag.replace('-sha256', '')}`);
    }
  });

  it('--r3-cite-path is an assertion against the derived path', () => {
    const { flags } = inputs();
    const lines = recording();
    run(['print', ...flags, '--r3-cite-path', sc.r3Path], lines.io);
    expect(code(() => run(['print', ...flags, '--r3-cite-path', 'control/inputs/else.json']))).toBe(
      'r4_r3_cite_path_mismatch',
    );
  });

  it('the shipped pins are used when none are injected (the synthetic run is not the real one)', () => {
    const { flags } = inputs();
    expect(code(() => runFreezeR4(['print', ...flags], nodeIo))).toBe(
      'r4_report_manifest_mismatch',
    );
  });

  describe('verify-run2', () => {
    function runTwo() {
      const dir = tmp();
      const put = (name: string, bytes: Uint8Array) => {
        writeFileSync(join(dir, name), bytes);
        return join(dir, name);
      };
      const flags = [
        '--run1b-report',
        put('r1-report.json', sc.run1.bytes.report),
        '--run1b-manifests',
        put('r1-manifests.json', sc.run1.bytes.manifests),
        '--run1b-registry',
        put('r1-registry.json', sc.run1.bytes.registry),
        '--run2-report',
        put('r2-report.json', sc.bytes.report),
        '--run2-manifests',
        put('r2-manifests.json', sc.bytes.manifests),
        '--run2-registry',
        put('r2-registry.json', sc.bytes.registry),
        '--sibling-of-seeded',
        put('sibling.json', sc.bytes.siblingOfSeeded),
        '--r4-bulk',
        put('bulk.json', sc.bytes.selectionR4Bulk),
        '--r4-families',
        put('families.json', sc.bytes.selectionR4Families),
        '--run2-cli-exit-code',
        '0',
        '--run1b-report-sha256',
        sc.run1.sha256,
      ];
      return { dir, put, flags };
    }
    it('accepts the run pair and prints the shas P2 enters', () => {
      const { flags } = runTwo();
      const { io, lines } = recording();
      run(['verify-run2', ...flags], io);
      const result = JSON.parse(lines.join('\n'));
      expect(result).toMatchObject({
        anchors: 2,
        dryRunReportSha256: sc.run1.sha256,
        run2: {
          manifestsSha256: sha256(sc.bytes.manifests),
          registrySha256: sha256(sc.bytes.registry),
          reportSha256: sha256(sc.bytes.report),
        },
      });
    });
    const set = (flags: string[], flag: string, value: string) => {
      const copy = [...flags];
      copy[copy.indexOf(flag) + 1] = value;
      return copy;
    };
    it('stops on a non-zero CLI exit code, a run-1b sha flag mismatch and a wrong run pair', () => {
      const { flags, put } = runTwo();
      expect(code(() => run(['verify-run2', ...set(flags, '--run2-cli-exit-code', '2')]))).toBe(
        'r4_run2_cli_exit',
      );
      expect(code(() => run(['verify-run2', ...set(flags, '--run2-cli-exit-code', 'x')]))).toBe(
        'invalid_cli_flag',
      );
      expect(
        code(() => run(['verify-run2', ...set(flags, '--run1b-report-sha256', sha256('other'))])),
      ).toBe('r4_input_sha_mismatch:--run1b-report');
      const swapped = set(flags, '--run2-manifests', put('same.json', sc.run1.bytes.manifests));
      expect(code(() => run(['verify-run2', ...swapped]))).not.toBe('did_not_throw');
    });
    it('the CLI exit code and the run-1b report sha are required flags', () => {
      const { flags } = runTwo();
      for (const flag of ['--run2-cli-exit-code', '--run1b-report-sha256']) {
        const without = flags.filter(
          (_, i) => i !== flags.indexOf(flag) && i !== flags.indexOf(flag) + 1,
        );
        expect(
          code(() => run(['verify-run2', ...without])),
          flag,
        ).toBe('missing_cli_flag');
      }
    });
  });
});
