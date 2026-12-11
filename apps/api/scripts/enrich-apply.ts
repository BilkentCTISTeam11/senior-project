import 'reflect-metadata';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Prisma } from '../src/generated/prisma/client';
import { PUBLIC_PRODUCT_INPUT } from '../src/catalog/public-where';
import { withCatalogRuntime } from './lib/catalog-runtime';
import { DryRunError } from './lib/enrich-dry-run';
import { applyOptions, decideFill, decideRevert, parseAppliedLine, TAG_FIELDS, type AppliedLine, type ApplyRecord, type SkipReason, type Tags } from './lib/enrich-apply';
import { enrichRunErrorMessage } from './lib/enrich-run';

const BATCH = 200;
const chunk = <T,>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
const arr = (v: string[]) => Prisma.sql`${v}::text[]`;
type Db = { $executeRaw: (q: Prisma.Sql) => Promise<number>; $queryRaw: <T>(q: Prisma.Sql) => Promise<T> };

async function main(): Promise<void> {
  const options = applyOptions(process.argv.slice(2));
  await withCatalogRuntime(async ({ prisma }) => {
    if (options.mode === 'revert') return revert(prisma, resolve(options.revert!));
    const resultsPath = resolve(options.results!);
    if (!existsSync(resultsPath)) throw new DryRunError('Results file not found');
    const directory = dirname(resultsPath);
    const parsed = JSON.parse(readFileSync(resultsPath, 'utf8')) as { records?: ApplyRecord[] };
    if (!Array.isArray(parsed.records)) throw new DryRunError('Results file has no records');
    const records = parsed.records;
    const ids = [...new Set(records.map((r) => r.input.id))];
    const current = new Map<string, Awaited<ReturnType<typeof loadRows>>[number]>();
    for (const part of chunk(ids, 1000)) for (const row of await loadRows(prisma, part)) current.set(row.id, row);
    const skipped: Record<SkipReason, number> = { NO_RESULT: 0, LOW_CONFIDENCE: 0, MISSING_OR_NOT_PUBLIC: 0, STALE_INPUT: 0, NOTHING_TO_FILL: 0 };
    const plans: { id: string; before: Tags; fields: Partial<Tags> }[] = [];
    const seen = new Set<string>();
    for (const record of records) {
      if (seen.has(record.input.id)) { skipped.NOTHING_TO_FILL++; continue; }
      seen.add(record.input.id);
      const row = current.get(record.input.id);
      const decision = decideFill(record, row ? { ...row, category: { id: row.categoryId } } : null, options.minConfidence);
      if (decision.action === 'skip') skipped[decision.reason]++; else plans.push({ id: record.input.id, before: decision.before, fields: decision.fields });
    }
    const filled = { colours: 0, materials: 0, styleTags: 0 };
    for (const p of plans) for (const f of TAG_FIELDS) if (p.fields[f]) filled[f]++;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let changed = 0, lost = 0;
    if (options.mode === 'dry') {
      writeFileSync(resolve(directory, 'plan.jsonl'), plans.map((p) => JSON.stringify({ id: p.id, before: p.before, fill: p.fields })).join('\n') + (plans.length ? '\n' : ''));
      changed = plans.length;
    } else {
      const applied: AppliedLine[] = [];
      for (const part of chunk(plans, BATCH)) {
        await prisma.$transaction(async (tx) => {
          for (const p of part) {
            const f = p.fields;
            // Each field is only set if it is still empty at write time.
            const set = (name: Prisma.Sql, col: string, v?: string[]) => v ? Prisma.sql`${name} = CASE WHEN cardinality(${Prisma.raw(col)}) = 0 THEN ${arr(v)} ELSE ${Prisma.raw(col)} END` : null;
            const sets = [set(Prisma.raw('colours'), 'colours', f.colours), set(Prisma.raw('materials'), 'materials', f.materials), set(Prisma.raw('style_tags'), 'style_tags', f.styleTags)].filter((s): s is Prisma.Sql => s !== null);
            const rows = await tx.$queryRaw<{ colours: string[]; materials: string[]; styleTags: string[] }[]>(Prisma.sql`UPDATE products SET ${Prisma.join(sets)}, updated_at = now() WHERE id = ${p.id} RETURNING colours, materials, style_tags AS "styleTags"`);
            const after = rows[0];
            if (!after) { lost++; continue; }
            const wrote = TAG_FIELDS.filter((n) => f[n] && JSON.stringify(after[n]) === JSON.stringify(f[n]));
            lost += TAG_FIELDS.filter((n) => f[n]).length - wrote.length;
            if (wrote.length) applied.push({ id: p.id, before: p.before, after: { colours: after.colours, materials: after.materials, styleTags: after.styleTags } });
          }
        });
      }
      changed = applied.length;
      const out = resolve(directory, `applied-${stamp}.jsonl`);
      writeFileSync(out, applied.map((l) => JSON.stringify(l)).join('\n') + (applied.length ? '\n' : ''));
      process.stdout.write(`applied file: ${out}\n`);
    }
    process.stdout.write(`${options.mode === 'dry' ? 'DRY RUN (nothing written)' : 'WRITE'}: records considered ${records.length}; products ${options.mode === 'dry' ? 'that would change' : 'changed'} ${changed}; fields filled (planned) colours ${filled.colours}, materials ${filled.materials}, styleTags ${filled.styleTags}; lost to concurrent edits ${lost}; skipped ${JSON.stringify(skipped)}; min confidence ${options.minConfidence}\n`);
  }, { label: 'enrich apply', database: process.env.ENRICH_DB ?? 'keyif_ai_chat' });
}

async function loadRows(prisma: { product: { findMany: Function } }, ids: string[]): Promise<{ id: string; name: string; description: string; width: number; depth: number; height: number; colours: string[]; materials: string[]; styleTags: string[]; categoryId: string }[]> {
  return prisma.product.findMany({ where: { ...PUBLIC_PRODUCT_INPUT, id: { in: ids } }, select: { id: true, name: true, description: true, width: true, depth: true, height: true, colours: true, materials: true, styleTags: true, categoryId: true } });
}

async function revert(prisma: Db & { product: { findMany: Function } }, file: string): Promise<void> {
  if (!existsSync(file)) throw new DryRunError('Applied file not found');
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(parseAppliedLine);
  let products = 0; const fields = { colours: 0, materials: 0, styleTags: 0 }; let conflicts = 0, missing = 0;
  for (const part of chunk(lines, BATCH)) {
    const rows = await prisma.product.findMany({ where: { id: { in: part.map((l) => l.id) } }, select: { id: true, colours: true, materials: true, styleTags: true } }) as ({ id: string } & Tags)[];
    const byId = new Map(rows.map((r) => [r.id, r]));
    await (prisma as unknown as { $transaction: (fn: (tx: Db) => Promise<void>) => Promise<void> }).$transaction(async (tx) => {
      for (const line of part) {
        const row = byId.get(line.id);
        if (!row) { missing++; continue; }
        const { restore, conflicts: c } = decideRevert(line, row);
        conflicts += c.length;
        const sets: Prisma.Sql[] = [];
        // Guard in SQL too: restore a field only while it still equals the applied value.
        if (restore.colours) sets.push(Prisma.sql`colours = CASE WHEN colours = ${arr(line.after.colours)} THEN ${arr(restore.colours)} ELSE colours END`);
        if (restore.materials) sets.push(Prisma.sql`materials = CASE WHEN materials = ${arr(line.after.materials)} THEN ${arr(restore.materials)} ELSE materials END`);
        if (restore.styleTags) sets.push(Prisma.sql`style_tags = CASE WHEN style_tags = ${arr(line.after.styleTags)} THEN ${arr(restore.styleTags)} ELSE style_tags END`);
        if (!sets.length) continue;
        await tx.$executeRaw(Prisma.sql`UPDATE products SET ${Prisma.join(sets)}, updated_at = now() WHERE id = ${line.id}`);
        products++;
        for (const n of TAG_FIELDS) if (restore[n]) fields[n]++;
      }
    });
  }
  process.stdout.write(`REVERT: lines ${lines.length}; products restored ${products}; fields restored colours ${fields.colours}, materials ${fields.materials}, styleTags ${fields.styleTags}; fields left alone (changed since apply) ${conflicts}; products missing ${missing}\n`);
}
main().catch((error: unknown) => {
  console.error(enrichRunErrorMessage(error));
  process.exitCode = 1;
});
