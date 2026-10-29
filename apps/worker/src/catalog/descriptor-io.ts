/** Explicit control-file I/O only; the sole asset operation is lstat for ABO mobile existence. */
import { lstat, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { CategoryRolesSchema, stableJson } from '@keyif/catalog-manifest';
import { normalizedPath, readUnderRoot, writeOutputs } from './inspect.js';
import { parseJson } from './errors.js';
import { manifestRows } from './descriptor-input.js';
import { parseHandoff } from './descriptor-provenance.js';
import {
  AboManifestRow,
  convertAbo,
  convertFixtures,
  convertSam,
  descriptorJsonl,
} from './descriptors.js';

export interface DescriptorOptions {
  root: string;
  manifests: string;
  mapped: string;
  sam: string;
  roles: string;
  nominalEvidence: string;
  handoff: string;
  outDir: string;
}
async function existsUnderRoot(root: string, path: string): Promise<boolean> {
  let cursor = await realpath(root);
  const parts = path.split('/');
  for (const [i, part] of parts.entries()) {
    cursor = resolve(cursor, part);
    let stat;
    try {
      stat = await lstat(cursor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error('symlink_not_allowed');
    if (i < parts.length - 1 && !stat.isDirectory()) throw new Error('invalid_directory');
    if (i === parts.length - 1 && (!stat.isFile() || stat.nlink !== 1))
      throw new Error('not_regular_file');
  }
  return true;
}

export async function writeDescriptors(options: DescriptorOptions) {
  const read = (path: string) =>
    readUnderRoot(options.root, normalizedPath(options.root, path), {
      hardReadCap: 32 * 1024 * 1024,
    });
  const paths = [
    'abo/manifest.jsonl',
    'fixtures/manifest.jsonl',
    'fixtures/manifest-fix.jsonl',
    'fixtures/manifest-fix2.jsonl',
    'sam3d/manifest.jsonl',
    'sam3d/manifest-fix.jsonl',
  ];
  const [
    abo,
    fixtureBase,
    fixtureFix,
    fixtureFix2,
    samBase,
    samFix,
    mapped,
    sam,
    rolesBytes,
    nominal,
    handoffBytes,
  ] = await Promise.all([
    ...paths.map((path) => read(`${options.manifests}/${path}`)),
    read(options.mapped),
    read(options.sam),
    read(options.roles),
    read(options.nominalEvidence),
    read(options.handoff),
  ]);
  const handoff = parseHandoff(handoffBytes!);
  const roles = CategoryRolesSchema.parse(parseJson(rolesBytes!.toString('utf8')));
  const mobilePaths = new Set<string>();
  for (const row of manifestRows(abo!, AboManifestRow, (row) => row.id)) {
    const path = `abo/mobile/${row.id}.glb`;
    if (await existsUnderRoot(options.root, path)) mobilePaths.add(path);
  }
  const aboRows = convertAbo(abo!, mapped!, (path) => mobilePaths.has(path), handoff);
  const fixture = convertFixtures(fixtureBase!, fixtureFix!, fixtureFix2!, roles, handoff);
  const samRows = convertSam(
    samBase!,
    samFix!,
    parseJson(sam!.toString('utf8')),
    nominal!,
    roles,
    handoff,
  );
  const outputs = [
    ['abo-descriptors.jsonl', descriptorJsonl(aboRows)],
    ['fixtures-descriptors.jsonl', descriptorJsonl(fixture.descriptors)],
    ['sam3d-descriptors.jsonl', descriptorJsonl(samRows)],
    ['fixture-sources.json', stableJson(fixture.sources)],
    ['fixture-fixes.json', stableJson(fixture.fixes)],
    ['generator-params.json', fixture.evidenceContent],
  ] as const;
  await writeOutputs(
    outputs.map(([path, content]) => ({ path: resolve(options.outDir, path), content })),
  );
  const counts: Record<string, Record<string, number>> = {};
  for (const [source, rows] of [
    ['abo', aboRows],
    ['renoda-fixture', fixture.descriptors],
    ['renoda-sam3d', samRows],
  ] as const) {
    const count = { records: rows.length, ok: 0, review: 0, budget_failed: 0, unknown: 0 };
    for (const row of rows) count[row.status as keyof Omit<typeof count, 'records'>]++;
    counts[source] = count;
  }
  return {
    counts,
    generatorDefaultRecords: fixture.generatorDefaultRecords,
    generatorOuterSizeRecords: fixture.generatorOuterSizeRecords,
    handoffSha256: handoff.sha256,
  };
}
