import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { slugify as categorySlugify } from '../admin/admin-categories.controller';
import { isSlugTaken, slugify, uniqueSlug, type ProductIdentityDb } from './product-identity';

describe('CV2-17 API slugify (shared Turkish fold)', () => {
  it.each([
    ['İç Mekan Lambası', 'ic-mekan-lambasi'],
    ['Kâse Îmaj Ûmit', 'kase-imaj-umit'],
    ['i\u0307stanbul Çiğ', 'istanbul-cig'],
    ['IŞIK ılık', 'isik-ilik'],
    ['Café', 'cafe'],
  ])('%s → %s', (input, out) => {
    expect(slugify(input)).toBe(out);
  });

  it('cuts at 70 without a trailing dash', () => {
    const out = slugify('Ahşap '.repeat(30));
    expect(out.length).toBeLessThanOrEqual(70);
    expect(out.endsWith('-')).toBe(false);
  });

  it('category slugs keep their Turkish output and fall back to kategori', () => {
    expect(categorySlugify('Duvar Kağıdı')).toBe('duvar-kagidi');
    expect(categorySlugify('İç Mekân')).toBe('ic-mekan');
    expect(categorySlugify('!!!')).toBe('kategori');
  });

  it('every slugify in apps/api/src delegates to the shared slugBase (no local fold left)', () => {
    const root = resolve(__dirname, '..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (name === 'generated') continue;
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts') && !path.endsWith('.spec.ts')) files.push(path);
      }
    };
    walk(root);
    const definitions = files.flatMap((file) => {
      const src = readFileSync(file, 'utf8');
      return [
        ...src.matchAll(
          /(?:function slugify\([^)]*\)[^{]*\{([\s\S]*?)\n\}|const slugify = \([^)]*\)[^=]*=>([^;]*);)/g,
        ),
      ].map((m) => ({ file, body: m[1] ?? m[2] ?? '' }));
    });
    expect(definitions.length).toBe(4);
    for (const d of definitions) expect(d.body, d.file).toMatch(/slugBase\(/);
  });
});

describe('CV2-17 taken set', () => {
  const db = (productSlugs: string[], redirectSlugs: string[]) => {
    const $queryRaw = vi.fn(async (sql: { text: string; values: unknown[] }) => {
      const slug = String(sql.values[0]);
      return [{ taken: productSlugs.includes(slug) || redirectSlugs.includes(slug) }];
    });
    return { product: {}, $queryRaw } as unknown as ProductIdentityDb & {
      $queryRaw: typeof $queryRaw;
    };
  };

  it('a former slug is taken like a live one, in one statement (L1)', async () => {
    const one = db([], []);
    await isSlugTaken(one, 'kase');
    expect(one.$queryRaw).toHaveBeenCalledOnce();
    expect(one.$queryRaw.mock.calls[0]![0].text).toMatch(
      /EXISTS .*products.* OR EXISTS .*product_slug_redirects/s,
    );
    expect(await isSlugTaken(db([], ['kase']), 'kase')).toBe(true);
    expect(await isSlugTaken(db(['kase'], []), 'kase')).toBe(true);
    expect(await isSlugTaken(db([], []), 'kase')).toBe(false);
  });

  it('uniqueSlug skips live and former slugs', async () => {
    expect(await uniqueSlug(db(['kase'], ['kase-2']), 'Kâse')).toBe('kase-3');
  });
});
