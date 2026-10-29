/**
 * CV2-05f1 end-to-end adapter check (dev tool, run with apps/worker/node_modules/.bin/tsx; never part of the app).
 *
 *   write-base CONFIG.json  writes a synthetic strict base bundle (final-v1 stand-in) + its referenced files
 *   check CONFIG.json       runs the committed 05f1b worker CLI modes on base + the Python-built additions bundle
 *                           (a09-parse, a09-descriptors, then the bulk gate when facts are supplied) with synthetic pins
 *
 * CONFIG: { root, baseDir, additionsDir, siblings, policy, candidates, aliases:{catalog,abo,fixtures,sam}, count }
 * Everything is synthetic: no server, no network, no real asset.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import console from 'node:console';
import { Buffer } from 'node:buffer';
import {
  a09ExpectedRefs,
  adaptA09Final,
  ArtifactSchema,
  bulkGateOptions,
  createAboRegistry,
  DEFAULT_LIMITS,
  evaluateGate,
  parseA09Final,
  sha256,
  type A09FinalBundle,
  type BulkReviewedPins,
} from '../../packages/catalog-manifest/src/index';
import { runA09Mode } from '../../apps/worker/src/catalog/a09-cli';
import { normalizedPath, readUnderRoot } from '../../apps/worker/src/catalog/inspect';
import {
  ABO_FAMILIES,
  ABO_MAPPED,
  bundleFor,
  context,
  factsFor,
  fileBytes,
  INPUT_FILES,
  LEAVES,
  R2_IDS,
  ROLES,
  selectionR2,
  SELECTION_ARTIFACT,
  standardRecords,
  verifyAll,
} from '../../packages/catalog-manifest/src/testing/a09-synthetic';

interface Config {
  root: string;
  baseDir: string;
  additionsDir: string;
  siblings: string;
  policy: string;
  candidates: string;
  aliases: { catalog: string; abo: string; fixtures: string; sam: string };
  count: number;
  mapped: string;
  families: string;
}
const config = JSON.parse(await readFile(process.argv[3]!, 'utf8')) as Config;
const mode = process.argv[2];

async function put(path: string, bytes: Buffer | Uint8Array | string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
}

if (mode === 'write-base') {
  const records = standardRecords();
  const bundle = bundleFor(records, R2_IDS);
  for (const ref of a09ExpectedRefs(records).values())
    await put(join(config.root, config.aliases[ref.root], ref.path), fileBytes(ref.root, ref.path));
  for (const [name, bytes] of Object.entries(bundle.files))
    await put(join(config.root, config.baseDir, name), Buffer.from(bytes));
  await put(join(config.root, config.baseDir, 'COMPLETED.json'), Buffer.from(bundle.completed));
  console.log(
    JSON.stringify({
      manifestSha256: bundle.manifestSha256,
      completedSha256: bundle.completedSha256,
    }),
  );
} else if (mode === 'check') {
  const base = JSON.parse(await readFile(join(config.root, 'base-pins.json'), 'utf8')) as {
    manifestSha256: string;
    completedSha256: string;
  };
  const additionsManifest = sha256(
    await readFile(join(config.root, config.additionsDir, 'final-manifest-v1.jsonl')),
  );
  const additionsCompleted = sha256(
    await readFile(join(config.root, config.additionsDir, 'COMPLETED.json')),
  );
  const pins: BulkReviewedPins = {
    policySha256: sha256(await readFile(config.policy)),
    candidatesSha256: sha256(await readFile(config.candidates)),
    siblingOfSeededSha256: sha256(await readFile(config.siblings)),
    additionsManifestSha256: additionsManifest,
    candidateCount: config.count,
    selectionR4BulkSha256: null,
    selectionR4FamiliesSha256: null,
  };
  const make = (command: 'a09-parse' | 'a09-descriptors') => {
    const flags = new Map<string, string>(
      Object.entries({
        '--root': config.root,
        '--final': config.baseDir,
        '--manifest-sha256': base.manifestSha256,
        '--completed-sha256': base.completedSha256,
        '--additions': config.additionsDir,
        '--profile': 'bulk-abo-1',
        '--additions-manifest-sha256': additionsManifest,
        '--additions-completed-sha256': additionsCompleted,
        '--additions-sibling-of-seeded': config.siblings,
        ...(command === 'a09-descriptors'
          ? {
              '--alias-catalog': config.aliases.catalog,
              '--alias-abo': config.aliases.abo,
              '--alias-fixtures': config.aliases.fixtures,
              '--alias-sam': config.aliases.sam,
              '--out-dir': join(config.root, 'descriptors-out'),
            }
          : {}),
      }),
    );
    const take = (key: string, optional = false): string => {
      const value = flags.get(key);
      flags.delete(key);
      if (!value && !optional) throw new Error(`missing_cli_flag ${key}`);
      return value ?? '';
    };
    const root = resolve(take('--root'));
    return runA09Mode(
      command,
      {
        root,
        take,
        finishFlags: () => {
          if (flags.size) throw new Error('unknown_cli_flags');
        },
        load: async (argument, kind = 'source_list', readCap = 32 * 1024 * 1024) => {
          const path = normalizedPath(root, argument);
          const bytes = await readUnderRoot(root, path, { hardReadCap: readCap });
          return { bytes, artifact: ArtifactSchema.parse({ path, sha256: sha256(bytes), kind }) };
        },
      },
      undefined,
      pins,
    );
  };
  await mkdir(join(config.root, 'descriptors-out'), { recursive: true });
  const parse = await make('a09-parse');
  const descriptors = await make('a09-descriptors');
  console.log(JSON.stringify({ parse, descriptors }));
  process.exitCode = parse === 0 && descriptors === 0 ? 0 : 1;
} else if (mode === 'gate') {
  // Adapter + bulk gate over base + additions, with measurements taken from the records (the synthetic inspector).
  const read = async (dir: string): Promise<A09FinalBundle> => {
    const files: Record<string, Uint8Array> = {};
    for (const name of [
      'A-09-final-manifest-report.md',
      'INPUTS.json',
      'SUMMARY.json',
      'fixture-approved-nominal.json',
      'final-manifest-v1.jsonl',
      'sam-approved-nominal.json',
    ])
      files[name] = await readFile(join(config.root, dir, name));
    const completed = await readFile(join(config.root, dir, 'COMPLETED.json'));
    return {
      completed,
      completedSha256: sha256(completed),
      files: files as A09FinalBundle['files'],
      manifestSha256: sha256(files['final-manifest-v1.jsonl']!),
    };
  };
  const baseBundle = await read(config.baseDir);
  const additions = await read(config.additionsDir);
  const merged = [...parseA09Final(baseBundle).records, ...parseA09Final(additions).records];
  const siblings = await readFile(config.siblings);
  const mappedBytes = await readFile(config.mapped);
  const mapped = JSON.parse(mappedBytes.toString('utf8')) as unknown[];
  const families = JSON.parse(await readFile(config.families, 'utf8')) as Record<string, string[]>;
  const pins: BulkReviewedPins = {
    policySha256: sha256(await readFile(config.policy)),
    candidatesSha256: sha256(await readFile(config.candidates)),
    siblingOfSeededSha256: sha256(siblings),
    additionsManifestSha256: additions.manifestSha256,
    candidateCount: config.count,
    selectionR4BulkSha256: null,
    selectionR4FamiliesSha256: null,
  };
  const ctx = context({
    verification: verifyAll(baseBundle, merged),
    processedFacts: factsFor(merged),
    aboMapped: [
      ...ABO_MAPPED,
      ...(mapped as { id: string }[]).filter((m) => !ABO_MAPPED.some((x) => x.id === m.id)),
    ],
    registry: createAboRegistry({ ...ABO_FAMILIES, ...families }, 'r1', {
      path: 'control/abo-families.json',
      sha256: sha256(INPUT_FILES.abo_families!.bytes),
    }),
    // the bulk records cite the pinned abo-mapped.json by digest (evidenceSha256); here that is the world's file
    aboMappedSha256: sha256(mappedBytes),
    sourceArtifacts: [
      { path: 'control/abo-mapped.json', sha256: sha256(mappedBytes), kind: 'source_list' },
      SELECTION_ARTIFACT,
    ],
    selection: selectionR2(),
    additions: { bundle: additions, siblingOfSeeded: siblings, pins },
  });
  const result = adaptA09Final(baseBundle, ctx);
  const gate = evaluateGate(
    result.manifests,
    ctx.selection,
    DEFAULT_LIMITS,
    ROLES,
    LEAVES,
    baseBundle.manifestSha256,
    bulkGateOptions(result.report.bulk!),
  );
  const ids = new Set(result.report.bulk!.gateIds);
  console.log(
    JSON.stringify({
      unrecognisedReasons: result.report.unrecognisedReasons,
      bulk: gate.records
        .filter((r) => ids.has(r.id))
        .map((r) => ({ id: r.id, admitted: r.admitted, reasons: r.reasons })),
      strictAdmitted: gate.records.filter((r) => !ids.has(r.id) && r.admitted).length,
    }),
  );
} else throw new Error('mode');
