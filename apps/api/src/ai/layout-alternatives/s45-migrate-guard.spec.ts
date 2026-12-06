import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = join(__dirname, '../../../prisma/scripts/s45-migrate-local.mjs');
const run = (url: string) => spawnSync(process.execPath, [script, 'status'], { env: { PATH: process.env.PATH ?? '', DATABASE_URL: url }, encoding: 'utf8' });
const BASE = 'postgresql://u:p@localhost:5432/keyif_ai_rules';

describe('s45-migrate-local.mjs guard (refusals happen before prisma starts)', () => {
  it('refuses redirecting query keys, other schemas, other hosts, databases and ports, and never prints the URL', () => {
    const bad = [`${BASE}?host=/tmp/x`, `${BASE}?hostaddr=10.0.0.1`, `${BASE}?service=prod`, `${BASE}?options=-c%20x`, `${BASE}?schema=other`, `${BASE}?sslmode=require`,
      'postgresql://u:p@db.example.com:5432/keyif_ai_rules', 'postgresql://u:p@localhost:5432/keyif_mobile', 'postgresql://u:p@localhost:5433/keyif_ai_rules', 'not a url', ''];
    for (const url of bad) {
      const r = run(url);
      expect(r.status, url).not.toBe(0);
      expect(r.stdout, url).not.toMatch(/target:/);
      expect(r.stderr, url).not.toContain('u:p@');
    }
  });
});
