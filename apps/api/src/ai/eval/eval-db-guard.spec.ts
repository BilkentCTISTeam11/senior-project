import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { adminUrlFor, assertCurrentDatabase, EvalDatabaseError, parseEvalDatabaseUrl, verifyConnectedDatabase } from '../../../test/live/eval/db-guard';
import { EXTRACT_SQL, MIGRATION_ONLY_SLUGS, percentile, percentilesOf, READ_ONLY_OPTIONS } from '../../../test/live/eval/extract-prices';

const url = (db: string, host = 'localhost') => `postgresql://keyif:secret@${host}:5432/${db}`;
const refused = (fn: () => unknown, reason?: string) => {
  try { fn(); } catch (e) {
    expect(e).toBeInstanceOf(EvalDatabaseError);
    if (reason) expect((e as EvalDatabaseError).reason).toBe(reason);
    expect(String((e as Error).message)).not.toContain('secret');
    return;
  }
  throw new Error('expected the database to be refused');
};

describe('eval database guard', () => {
  it.each(['keyif', 'keyif_catalog', 'keyif_catalog_v2', 'keyif_mobile_m8', 'keyif_ai_e2e'])('rejects %s before any connection', (db) => {
    refused(() => parseEvalDatabaseUrl(url(db)), 'NAME');
  });

  it('rejects a non-local host even with the right database name', () => {
    refused(() => parseEvalDatabaseUrl(url('keyif_ai_eval', 'db.example.com')), 'HOST');
    refused(() => parseEvalDatabaseUrl(url('keyif_ai_eval', '10.0.0.5')), 'HOST');
  });

  it('accepts keyif_ai_eval and keyif_ai_eval_x1 on localhost, 127.0.0.1 and ::1', () => {
    expect(parseEvalDatabaseUrl(url('keyif_ai_eval')).name).toBe('keyif_ai_eval');
    expect(parseEvalDatabaseUrl(url('keyif_ai_eval_x1')).name).toBe('keyif_ai_eval_x1');
    expect(parseEvalDatabaseUrl(url('keyif_ai_eval', '127.0.0.1')).host).toBe('127.0.0.1');
    expect(parseEvalDatabaseUrl('postgresql://u:p@[::1]:5432/keyif_ai_eval').name).toBe('keyif_ai_eval');
  });

  it('rejects look-alike names, a missing URL, a wrong protocol and host or dbname overrides in the query', () => {
    refused(() => parseEvalDatabaseUrl(url('keyif_ai_eval-x')), 'NAME');
    refused(() => parseEvalDatabaseUrl(url('keyif_ai_evalx;drop')), 'NAME');
    refused(() => parseEvalDatabaseUrl(url('xkeyif_ai_eval')), 'NAME');
    refused(() => parseEvalDatabaseUrl(undefined), 'MISSING');
    refused(() => parseEvalDatabaseUrl(''), 'MISSING');
    refused(() => parseEvalDatabaseUrl('not a url'), 'UNPARSEABLE');
    refused(() => parseEvalDatabaseUrl('mysql://localhost/keyif_ai_eval'), 'PROTOCOL');
    refused(() => parseEvalDatabaseUrl(`${url('keyif_ai_eval')}?host=other.example.com`), 'OVERRIDE');
    refused(() => parseEvalDatabaseUrl(`${url('keyif_ai_eval')}?dbname=keyif`), 'OVERRIDE');
  });

  it('refuses when the path says keyif_ai_eval but current_database() says something else (fake connection)', async () => {
    parseEvalDatabaseUrl(url('keyif_ai_eval'));
    await expect(verifyConnectedDatabase(async () => 'keyif')).rejects.toBeInstanceOf(EvalDatabaseError);
    await expect(verifyConnectedDatabase(async () => 'keyif_catalog')).rejects.toBeInstanceOf(EvalDatabaseError);
    await expect(verifyConnectedDatabase(async () => undefined)).rejects.toBeInstanceOf(EvalDatabaseError);
    await expect(verifyConnectedDatabase(async () => 'keyif_ai_eval')).resolves.toBe('keyif_ai_eval');
    refused(() => assertCurrentDatabase(null));
  });

  it('the admin URL used by eval:db points at the postgres database of the same server', () => {
    expect(new URL(adminUrlFor(parseEvalDatabaseUrl(url('keyif_ai_eval')))).pathname).toBe('/postgres');
  });
});

describe('extract-prices is read-only by construction', () => {
  it('sends exactly one statement and it is a SELECT', () => {
    const statement = EXTRACT_SQL.trim().replace(/;$/, '');
    expect(statement).not.toContain(';');
    expect(statement.toUpperCase().startsWith('SELECT ')).toBe(true);
    expect(statement).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|COPY|VACUUM)\b/i);
  });

  it('the connection and the transaction are read-only', () => {
    expect(READ_ONLY_OPTIONS).toBe('-c default_transaction_read_only=on');
    const source = readFileSync(resolve(__dirname, '../../../test/live/eval/extract-prices.ts'), 'utf8');
    expect(source).toContain("options: READ_ONLY_OPTIONS");
    expect(source).toContain("'BEGIN READ ONLY'");
    expect(source).toContain('SHOW transaction_read_only');
    // The only query calls on the source connection are BEGIN READ ONLY, SHOW, the SELECT and ROLLBACK.
    const queries = [...source.matchAll(/client\.query(?:<[^>]*>)?\(([^)]*)\)/g)].map((m) => m[1]!.trim());
    expect(queries).toEqual(["'BEGIN READ ONLY'", "'SHOW transaction_read_only'", 'EXTRACT_SQL', "'ROLLBACK'"]);
  });

  it('turns rows into percentiles, ignores flat samples and thin categories, and fails on an unknown slug', () => {
    expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    const rows = [1000, 2000, 3000, 4000, 8000].map((price) => ({ slug: 'kanepe', price })).concat([{ slug: 'sehpa', price: 100 }, { slug: 'sehpa', price: 100 }]);
    const out = percentilesOf(rows, '2026-10-29T00:00:00Z');
    expect(Object.keys(out)).toEqual(['kanepe']);
    expect(out.kanepe!.source).toEqual({ db: 'keyif_catalog', at: '2026-10-29T00:00:00Z', rowCount: 5 });
    expect(() => percentilesOf([{ slug: 'no-such-category', price: 5 }], 'now')).toThrow(/unknown to this branch/);
    expect(MIGRATION_ONLY_SLUGS.has('kirlent')).toBe(true);
    expect(percentilesOf([{ slug: 'kirlent', price: 5 }], 'now')).toEqual({});
  });
});

describe('wiring grep: the harness never reaches the app, the real usage ledger or the source catalogue', () => {
  const dir = resolve(__dirname, '../../../test/live/eval');
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'extract-prices.ts');
  const source = (f: string) => readFileSync(resolve(dir, f), 'utf8');

  it('has files to check', () => { expect(files).toContain('eval.live.ts'); expect(files).toContain('run-cell.ts'); });

  it.each(files)('%s imports neither AiUsageService, AppModule nor Nest bootstrap, and never names the source database', (f) => {
    const text = source(f);
    expect(text).not.toMatch(/AiUsageService/);
    expect(text).not.toMatch(/AppModule/);
    expect(text).not.toMatch(/createTestApp|NestFactory|Test\.createTestingModule/);
    expect(text).not.toMatch(/keyif_catalog/);
  });

  it('only eval-db and seed-catalogue write to a database, only through the checked URL', () => {
    for (const f of files) {
      const text = source(f);
      if (!['eval-db.ts', 'seed-catalogue.ts'].includes(f)) expect(text, f).not.toMatch(/DROP DATABASE|CREATE DATABASE|\.create\(|\.createMany\(|\.deleteMany\(/);
    }
    expect(source('eval-db.ts')).toContain('parseEvalDatabaseUrl(rawUrl)');
    expect(source('seed-catalogue.ts')).toContain('parseEvalDatabaseUrl(databaseUrl)');
    expect(source('eval.live.ts')).toContain('process.env.DATABASE_URL = db.url');
  });
});
