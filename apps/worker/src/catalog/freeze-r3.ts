/**
 * CV2-05a7d step F, local only (run with `node --import tsx`; not imported by cli.ts, so not in the
 * inspector bundle). Thin fs wrapper: every rule lives in `@keyif/catalog-manifest` (r3-freeze.ts).
 *
 *   node --import tsx src/catalog/freeze-r3.ts --report <P report.json> --out-dir <dir>
 *     [--bundle-sha256 <P bundle sha>] [--a09-run <A09_RUN>]
 *
 * Writes selection-r3.json and category-overrides-r3.json (stableJson bytes) into the required
 * --out-dir and prints their sha256. Nothing is written unless the report belongs to the pinned
 * inputs and every check holds; an existing file with other bytes is never overwritten.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  byteCompare,
  CategoryRolesSchema,
  checkR3Difference,
  createSelectionRevision3,
  deriveR3Overrides,
  parseStrictJson,
  r3DeviationDrops,
  R3_REPORT_PINS,
  selectionCounts,
  SelectionSchema,
  sha256,
  SourceSchema,
  stableJson,
  verifyR3ReportIdentity,
  verifyR3PNumbers,
} from '@keyif/catalog-manifest';
import { canonicalLeaves } from './a09-cli.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const dataDir = resolve(root, 'packages/catalog-manifest/data');
const strict = (bytes: Uint8Array) => parseStrictJson(Buffer.from(bytes).toString('utf8'));

const ChangesFile = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.string().min(1),
  reason: z.string().min(1),
  changes: z.array(
    z.strictObject({
      source: SourceSchema,
      modelId: z.string().min(1),
      change: z.enum(['add', 'drop']),
      reason: z.string().min(1),
    }),
  ),
});
const OVERRIDES_REVISION = 'r3-k1-a09-final-plus-05a7';

function flags(argv: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith('--') || !value || value.startsWith('--') || map.has(key))
      throw new Error('invalid_cli_flag');
    map.set(key, value);
  }
  return map;
}

const ReportRow = z.object({
  id: z.string(),
  sourceId: z.string(),
  source: SourceSchema,
  modelId: z.string(),
  aStatus: z.enum(['accepted', 'quarantined', 'rejected']),
  selected: z.boolean(),
  blockers: z.array(z.string()),
  grossDeviation: z.boolean(),
  referenceDeviation: z.array(
    z.object({
      kind: z.enum([
        'a02_target',
        'generator_params',
        'equivalent_product',
        'retired_market_average',
      ]),
      maxRatio: z.number(),
      axes: z.object({
        width: z.number().optional(),
        depth: z.number().optional(),
        height: z.number().optional(),
      }),
      gross: z.boolean(),
    }),
  ),
  equivalents: z.array(z.string()),
  category: z.object({
    a: z.string().nullable(),
    b: z.string().nullable(),
    used: z.enum(['a', 'b', 'none']),
    slug: z.string(),
  }),
});

/** Writes `bytes` unless the file exists with other bytes (a pinned file is never rewritten). */
function writeOnce(path: string, bytes: Buffer): void {
  if (existsSync(path) && sha256(readFileSync(path)) !== sha256(bytes))
    throw new Error(`r3_output_exists_with_other_bytes:${path}`);
  writeFileSync(path, bytes);
}

function main(argv: string[]): void {
  const args = flags(argv);
  const reportPath = args.get('--report');
  const outDirArg = args.get('--out-dir');
  if (!reportPath || !outDirArg) throw new Error('missing_cli_flag');
  const outDir = resolve(outDirArg);
  const base = readFileSync(resolve(dataDir, 'selection-r2.json'));
  if (sha256(base) !== R3_REPORT_PINS.baseSelectionSha256) throw new Error('r3_base_pin_mismatch');
  const r2 = SelectionSchema.parse(strict(base));
  if (sha256(stableJson(r2)) !== R3_REPORT_PINS.baseSelectionSha256)
    throw new Error('r3_base_not_stable');
  const changesFile = ChangesFile.parse(
    strict(readFileSync(resolve(dataDir, 'selection-r3-changes.json'))),
  );

  const reportBytes = readFileSync(resolve(reportPath));
  const report = z
    .object({
      adapter: z.object({
        manifestSha256: z.string(),
        completedSha256: z.string(),
        samEquivalentsSha256: z.string().nullable(),
        selection: z.object({
          sha256: z.string(),
          aOnly: z.array(z.string()),
          bOnly: z.array(z.string()),
          missingFromA: z.array(z.string()),
        }),
        supplement: z
          .object({
            manifestSha256: z.string(),
            completedSha256: z.string(),
            replaced: z.array(z.string()),
          })
          .nullable(),
        unrecognisedReasons: z.record(z.string(), z.unknown()),
        referenceDeviationGrossRatio: z.number(),
        records: z.array(ReportRow),
      }),
    })
    .parse(strict(reportBytes)).adapter;
  verifyR3ReportIdentity(report);

  const selection = createSelectionRevision3({
    base: r2,
    revision: changesFile.revision,
    reason: changesFile.reason,
    changes: changesFile.changes,
    sourceArtifacts: r2.sourceArtifacts,
  });
  const counts = selectionCounts(selection);
  const r3Ids = new Set(selection.records.map((r) => `${r.source}:${r.modelId}`));
  const numbers = verifyR3PNumbers(report, r2, selection);

  const difference = checkR3Difference(report.selection, changesFile.changes);
  const overrides = deriveR3Overrides(report, r3Ids);
  const catalog = strict(readFileSync(resolve(root, 'seed/catalog.json')));
  const roles = CategoryRolesSchema.parse(
    strict(readFileSync(resolve(dataDir, 'category-roles.json'))),
  );
  const leaves = new Set(canonicalLeaves(catalog, roles));
  const deviation = r3DeviationDrops(
    report,
    r3Ids,
    leaves,
    new Set(overrides.map((o) => o.sourceId)),
  );
  if (deviation.drops.length) {
    console.error(stableJson({ drops: deviation.drops }));
    throw new Error('r3_deviation_drops_found');
  }

  const overridesFile = { schemaVersion: 1, revision: OVERRIDES_REVISION, overrides };
  const selectionBytes = Buffer.from(stableJson(selection));
  const overridesBytes = Buffer.from(stableJson(overridesFile));
  mkdirSync(outDir, { recursive: true });
  writeOnce(resolve(outDir, 'selection-r3.json'), selectionBytes);
  writeOnce(resolve(outDir, 'category-overrides-r3.json'), overridesBytes);
  console.info(
    stableJson({
      reportSha256: sha256(reportBytes),
      bundleSha256: args.get('--bundle-sha256') ?? null,
      a09Run: args.get('--a09-run') ?? null,
      counts,
      total: selection.records.length,
      pNumbers: numbers,
      selectionSha256: sha256(selectionBytes),
      categoryOverridesSha256: sha256(overridesBytes),
      overrideRows: overrides.length,
      overrideIds: overrides.map((o) => o.sourceId),
      difference,
      deviationKept: deviation.kept.map((k) => k.id).sort(byteCompare),
      deviationDrops: deviation.drops.length,
    }).trim(),
  );
}

// Script only: importing this module (or the emitted dist copy) never runs the freeze.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main(process.argv.slice(2));
