import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const here = new URL('.', import.meta.url).pathname;
const importerFiles = readdirSync(here).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
const source = (f: string) => readFileSync(join(here, f), 'utf8');
const imports = (text: string) => [...text.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!);

describe('importer boundaries (05b-3)', () => {
  it('the importer never uses fetch and only public-http.ts touches the network', () => {
    for (const f of importerFiles) {
      const text = source(f);
      expect(text, f).not.toMatch(/\bfetch\s*\(/);
      expect(text, f).not.toMatch(/globalThis\.fetch/);
      const network = imports(text).filter((i) =>
        /^(node:)?(https?|http2|net|tls|dgram|dns)$|^undici/.test(i),
      );
      if (f === 'public-http.ts') expect(network.sort()).toEqual(['node:http', 'node:https']);
      else expect(network, f).toEqual([]);
    }
  });
  it('never imports ambient configuration, the app db/storage modules, queues or prisma', () => {
    for (const f of importerFiles)
      for (const i of imports(source(f)))
        expect(i, f).not.toMatch(
          /(^|\/)(config|db|storage)(\.js)?$|^dotenv|^bullmq$|^ioredis$|prisma|catalog-inspect|a09-cli/,
        );
  });
  it('only rollback.ts (purge) and demo-cleanup.ts delete objects; only demo-cleanup.ts lists; upload and mirror never delete, list, or touch policy/buckets', () => {
    for (const f of importerFiles) {
      const text = source(f);
      if (!['rollback.ts', 'demo-cleanup.ts'].includes(f))
        expect(text, f).not.toMatch(/DeleteObject/);
      if (f !== 'demo-cleanup.ts') expect(text, f).not.toMatch(/ListObjects/);
      expect(text, f).not.toMatch(
        /PutBucket|CreateBucket|DeleteBucket|PutBucketPolicy|PutBucketCors|Lifecycle/,
      );
    }
    expect(source('upload.ts')).not.toMatch(/Delete/);
    expect(source('mirror.ts')).not.toMatch(/Delete/);
  });
  it('the inspector (src/catalog) never imports the importer', () => {
    const dir = join(here, '..', 'catalog');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts')))
      expect(readFileSync(join(dir, f), 'utf8'), f).not.toMatch(/catalog-import/);
  });
  it('the bundle reader and the stage code have no write or delete calls outside fsutil', () => {
    for (const f of ['bundle.ts', 'measure.ts', 'derive-mobile.ts', 'report.ts', 'snapshot.ts'])
      expect(source(f), f).not.toMatch(/writeFile|unlink|rm\(|rename\(|mkdir/);
  });
});
