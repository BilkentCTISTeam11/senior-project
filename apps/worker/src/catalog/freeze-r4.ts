/**
 * CV2-05f2d, local only (run with `node --import tsx`; not imported by cli.ts, so not in the inspector bundle). Thin fs wrapper of the r4 freeze:
 * every rule lives in `@keyif/catalog-manifest/r4-freeze` (spec `CV2-05f2d-r4-freeze.md`). It reads only the flagged input files; the reviewed
 * repository data (r3, widened roles, leaves) is the embedded copy the importer verifies against.
 *
 *   print   --report R --report-sha256 H --manifests M --manifests-sha256 H --registry G --registry-sha256 H --sibling-of-seeded S [--r3-cite-path P]
 *   write   <the same> --out-dir D --expect-bulk-sha256 H --expect-families-sha256 H
 *   verify-run2 --run1b-report R --run1b-manifests M --run1b-registry G --run2-report R --run2-manifests M --run2-registry G
 *               --sibling-of-seeded S --r4-bulk B --r4-families F [--run2-cli-exit-code N]
 *
 * `print` runs every check and prints the release summary (stableJson); it writes nothing. `write` runs the same, requires the shas of the two files
 * to equal the owner-released ones, then writes `selection-r4-bulk.json`, `selection-r4-families.json` and `r4-freeze-summary.json` into the
 * required --out-dir. An existing file with other bytes is never overwritten (nothing is written then). `verify-run2` is the run-2 acceptance.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha256, stableJson } from '@keyif/catalog-manifest';
import {
  assertR4Writable,
  deriveR4Freeze,
  verifyR4Run2,
  type R4Expected,
  type R4FreezePins,
} from '@keyif/catalog-manifest/r4-freeze';
import type { BulkImportPins, BulkReviewedData } from '@keyif/catalog-manifest/bulk-import';

/** File access, injectable so tests can observe every read and write. */
export interface FreezeIo {
  read(path: string): Buffer;
  exists(path: string): boolean;
  mkdir(path: string): void;
  /** Exclusive create: throws if the file exists (the wrapper has already decided it does not). */
  create(path: string, bytes: Buffer): void;
  out(line: string): void;
}
export const nodeIo: FreezeIo = {
  read: (path) => readFileSync(path),
  exists: (path) => existsSync(path),
  mkdir: (path) => void mkdirSync(path, { recursive: true }),
  create: (path, bytes) => writeFileSync(path, bytes, { flag: 'wx' }),
  out: (line) => console.info(line),
};
/** Tests inject synthetic pins and data; the script uses the shipped ones. */
export interface FreezeDeps {
  pins?: R4FreezePins;
  data?: BulkReviewedData;
  expected?: R4Expected;
  importPins?: BulkImportPins;
}

const INPUT_FLAGS = [
  '--report',
  '--report-sha256',
  '--manifests',
  '--manifests-sha256',
  '--registry',
  '--registry-sha256',
  '--sibling-of-seeded',
  '--r3-cite-path',
] as const;
const MODES: Record<string, { required: readonly string[]; optional: readonly string[] }> = {
  print: {
    required: INPUT_FLAGS.filter((f) => f !== '--r3-cite-path'),
    optional: ['--r3-cite-path'],
  },
  write: {
    required: [
      ...INPUT_FLAGS.filter((f) => f !== '--r3-cite-path'),
      '--out-dir',
      '--expect-bulk-sha256',
      '--expect-families-sha256',
    ],
    optional: ['--r3-cite-path'],
  },
  'verify-run2': {
    required: [
      '--run1b-report',
      '--run1b-manifests',
      '--run1b-registry',
      '--run2-report',
      '--run2-manifests',
      '--run2-registry',
      '--sibling-of-seeded',
      '--r4-bulk',
      '--r4-families',
    ],
    optional: ['--run2-cli-exit-code', '--run1b-report-sha256'],
  },
};

/** `--key value` pairs after the mode; a flag twice, without a value, or outside the mode's list is `invalid_cli_flag`. */
function flags(mode: string, argv: readonly string[]): Map<string, string> {
  const allowed = MODES[mode]!;
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (
      !key?.startsWith('--') ||
      !value ||
      value.startsWith('--') ||
      map.has(key) ||
      ![...allowed.required, ...allowed.optional].includes(key)
    )
      throw new Error('invalid_cli_flag');
    map.set(key, value);
  }
  for (const key of allowed.required) if (!map.has(key)) throw new Error('missing_cli_flag');
  return map;
}

/** Reads a flagged file; a `--x-sha256` flag is a transport check against the bytes (`r4_input_sha_mismatch:<flag>`). */
function readInput(
  io: FreezeIo,
  args: Map<string, string>,
  flag: string,
  shaFlag?: string,
): Buffer {
  const bytes = io.read(resolve(args.get(flag)!));
  if (shaFlag && args.has(shaFlag) && sha256(bytes) !== args.get(shaFlag))
    throw new Error(`r4_input_sha_mismatch:${flag}`);
  return bytes;
}

const OUTPUTS = ['selection-r4-bulk.json', 'selection-r4-families.json', 'r4-freeze-summary.json'];

/** Runs one mode; throws a stable-code `Error` for any failed check. Exported for tests. */
export function runFreezeR4(
  argv: readonly string[],
  io: FreezeIo = nodeIo,
  deps: FreezeDeps = {},
): void {
  const [mode, ...rest] = argv;
  if (!mode || !Object.hasOwn(MODES, mode)) throw new Error('invalid_cli_mode');
  const args = flags(mode, rest);

  if (mode === 'verify-run2') {
    const run1bReport = readInput(io, args, '--run1b-report', '--run1b-report-sha256');
    const exit = args.get('--run2-cli-exit-code');
    if (exit !== undefined && !/^\d{1,3}$/.test(exit)) throw new Error('invalid_cli_flag');
    const result = verifyR4Run2(
      {
        run1b: {
          report: run1bReport,
          manifests: readInput(io, args, '--run1b-manifests'),
          registry: readInput(io, args, '--run1b-registry'),
        },
        run2: {
          report: readInput(io, args, '--run2-report'),
          manifests: readInput(io, args, '--run2-manifests'),
          registry: readInput(io, args, '--run2-registry'),
        },
        siblingOfSeeded: readInput(io, args, '--sibling-of-seeded'),
        selectionR4Bulk: readInput(io, args, '--r4-bulk'),
        selectionR4Families: readInput(io, args, '--r4-families'),
      },
      deps.importPins,
      deps.data,
      exit === undefined ? {} : { cliExitCode: Number(exit) },
    );
    io.out(stableJson(result).trim());
    return;
  }

  const result = deriveR4Freeze(
    {
      report: readInput(io, args, '--report', '--report-sha256'),
      manifests: readInput(io, args, '--manifests', '--manifests-sha256'),
      registry: readInput(io, args, '--registry', '--registry-sha256'),
      siblingOfSeeded: readInput(io, args, '--sibling-of-seeded'),
      ...(args.has('--r3-cite-path') ? { r3CitePath: args.get('--r3-cite-path')! } : {}),
    },
    deps.pins,
    deps.data,
    deps.expected,
  );
  if (mode === 'print') {
    io.out(stableJson(result.summary).trim());
    return;
  }

  // write: the released shas first, then every output checked before the first byte is written.
  assertR4Writable(
    result,
    args.get('--expect-bulk-sha256')!,
    args.get('--expect-families-sha256')!,
  );
  const outDir = resolve(args.get('--out-dir')!);
  const files = new Map<string, Buffer>([
    [OUTPUTS[0]!, result.bulkBytes],
    [OUTPUTS[1]!, result.familiesBytes],
    [OUTPUTS[2]!, Buffer.from(stableJson(result.summary))],
  ]);
  const todo: Array<[string, Buffer]> = [];
  for (const [name, bytes] of files) {
    const path = resolve(outDir, name);
    if (io.exists(path)) {
      if (sha256(io.read(path)) !== sha256(bytes))
        throw new Error(`r4_output_exists_with_other_bytes:${path}`);
    } else todo.push([path, bytes]);
  }
  io.mkdir(outDir);
  for (const [path, bytes] of todo) io.create(path, bytes);
  io.out(
    stableJson({
      written: todo.map(([path]) => path),
      unchanged: [...files.keys()].length - todo.length,
      bulkSha256: result.bulkSha256,
      familiesSha256: result.familiesSha256,
      r3Path: result.r3Path,
    }).trim(),
  );
}

// Script only: importing this module never runs the freeze.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    runFreezeR4(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
