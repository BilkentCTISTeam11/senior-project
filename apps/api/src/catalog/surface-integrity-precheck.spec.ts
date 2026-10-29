import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../prisma');
const migration = readFileSync(resolve(root, 'migrations/20261027213000_surface_integrity_on_specs/migration.sql'), 'utf8');
const precheck = readFileSync(resolve(root, 'preconditions/20261027213000_surface_integrity.precheck.sql'), 'utf8');

/** The plpgsql body of the migration's preflight function, between its $$ delimiters. */
function preflightBody(sql: string): string {
  const start = sql.indexOf('CREATE FUNCTION "surface_integrity_preflight"() RETURNS void AS $$\n');
  const open = sql.indexOf('$$\n', start) + 3;
  return sql.slice(open, sql.indexOf('$$ LANGUAGE plpgsql;', open));
}

describe('CV2-03r live precheck', () => {
  it('runs exactly the predicates of the migration preflight', () => {
    const body = preflightBody(migration);
    expect(body).toContain("RAISE EXCEPTION 'surface_integrity preflight");
    expect(precheck).toContain(`DO $$\n${body}$$;`);
    expect(body).toContain("'Infinity'::numeric");
  });

  it('adds an informational count of ACTIVE surfaces outside the surface root, never a refusal', () => {
    const info = precheck.slice(precheck.indexOf('surface_integrity info') - 600);
    expect(precheck).toContain("RAISE NOTICE 'surface_integrity info");
    expect(info).not.toMatch(/RAISE EXCEPTION/);
  });

  it('is read only and writes nothing', () => {
    expect(precheck).toMatch(/^BEGIN READ ONLY;$/m);
    expect(precheck.trimEnd().endsWith('ROLLBACK;')).toBe(true);
    const code = precheck.split('\n').filter((line) => !line.trimStart().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|LOCK)\b/);
  });

  it('migration order: preflight, locks, preflight again, then the DDL; no data repair', () => {
    const calls = [...migration.matchAll(/SELECT "surface_integrity_preflight"\(\);/g)].map((m) => m.index!);
    const lock = migration.indexOf('LOCK TABLE "products" IN ACCESS EXCLUSIVE MODE');
    expect(calls).toHaveLength(2);
    expect(calls[0]).toBeLessThan(lock);
    expect(lock).toBeLessThan(calls[1]!);
    expect(calls[1]).toBeLessThan(migration.indexOf('CREATE FUNCTION "products_kind_immutable"'));
    // Function bodies (the content-version touch trigger legitimately UPDATEs products) are not top-level statements.
    const ddl = migration
      .slice(migration.indexOf('DROP FUNCTION "surface_integrity_preflight"()'))
      .replace(/\$\$[\s\S]*?\$\$/g, '$$$$');
    expect(ddl).not.toMatch(/^\s*(UPDATE|INSERT|DELETE)\b/m);
    expect(ddl).not.toMatch(/ALTER TYPE/);
    expect(migration).not.toMatch(/CREATE (TYPE|TABLE)|ADD COLUMN/);
  });
});
