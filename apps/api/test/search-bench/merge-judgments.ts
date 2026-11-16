import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertRunId } from './db-guard';
import { readJudgments, type Fingerprint } from './metrics';
type Provenance = Record<string, Record<string, { runId: string; catalogueFingerprint: Fingerprint }>>;
function main(): void {
  const [file, flag, ...rest] = process.argv.slice(2);
  if (!file || (flag && flag !== '--overwrite') || rest.length) throw new Error('Usage: merge-judgments.ts <file> [--overwrite]');
  const incoming = JSON.parse(readFileSync(resolve(file), 'utf8'));
  const grades = readJudgments(incoming);
  const queries: { id: string }[] = JSON.parse(readFileSync(resolve(__dirname, 'queries.json'), 'utf8'));
  const queryIds = new Set(queries.map((q) => q.id));
  for (const query of Object.keys(grades)) if (!queryIds.has(query)) throw new Error(`Unknown query id: ${query}`);
  const target = resolve(__dirname, 'judgments.json');
  const existing = JSON.parse(readFileSync(target, 'utf8'));
  const merged = readJudgments(existing);
  const provenance: Provenance = existing._meta ?? {};
  for (const [query, families] of Object.entries(grades)) for (const [family, grade] of Object.entries(families)) {
    const source = incoming._meta?.[query]?.[family];
    if (!source || typeof source.runId !== 'string' || !source.catalogueFingerprint || !Number.isInteger(source.catalogueFingerprint.productCount) || source.catalogueFingerprint.productCount < 0 || (source.catalogueFingerprint.maxUpdatedAt !== null && (typeof source.catalogueFingerprint.maxUpdatedAt !== 'string' || !Number.isFinite(Date.parse(source.catalogueFingerprint.maxUpdatedAt))))) throw new Error(`Missing/invalid provenance: ${query}/${family}`);
    assertRunId(source.runId);
    if (merged[query]?.[family] !== undefined && flag !== '--overwrite') continue;
    merged[query] ??= {}; merged[query][family] = grade;
    provenance[query] ??= {}; provenance[query][family] = source;
  }
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ ...merged, _meta: provenance }, null, 2) + '\n', { flag: 'wx' });
    renameSync(temporary, target);
  } finally { rmSync(temporary, { force: true }); }
  process.stdout.write(`Merged judgments into ${target}\n`);
}
try { main(); } catch (error) { console.error(error instanceof Error ? error.message : 'Merge failed'); process.exitCode = 1; }
