import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sha256 } from './identity';
import { objectIds } from './object-import';
import { seedSlug } from './slug';
import {
  loadNamedSurfaceSet,
  planSurfaceImport,
  recordSha256,
  surfaceIds,
  type SurfaceSnapshot,
} from './surface-import';
import { deriveSiblingSlug } from './variant-labels';

/** CV2-17 §3/§7: the pre-CV2-17 `seedSlug`, frozen here only to prove which committed slugs the fold changes and which it does not. */
const preCv217SeedSlug = (publicName: string, productKey: string) => {
  const base = publicName
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return `${base || 'product'}-${sha256(productKey).slice(0, 8)}`;
};
const preCv217SiblingSlug = (name: string, modelKey: string) =>
  preCv217SeedSlug(name.replace(/ı/gu, 'i').replace(/İ/gu, 'I'), modelKey);
const preCv217ObjectSlug = (name: string, productKey: string) =>
  preCv217SeedSlug(name.replace(/ı/g, 'i'), productKey);

const data = (name: string) =>
  JSON.parse(readFileSync(new URL(`../data/${name}`, import.meta.url), 'utf8'));

describe('CV2-17 committed slugs before/after the fold', () => {
  it('the 267 seed metadata slugs are byte-identical (and equal the committed `slug` field)', () => {
    const rows: { publicName: string; productKey: string; slug: string }[] = [];
    JSON.stringify(data('seed-v2-metadata.json'), (_k, v) => {
      if (
        v &&
        typeof v === 'object' &&
        typeof v.publicName === 'string' &&
        typeof v.productKey === 'string'
      )
        rows.push(v);
      return v;
    });
    expect(rows).toHaveLength(267);
    for (const r of rows) {
      expect(seedSlug(r.publicName, r.productKey)).toBe(
        preCv217SeedSlug(r.publicName, r.productKey),
      );
      expect(seedSlug(r.publicName, r.productKey)).toBe(r.slug);
    }
  });

  it('the 9 object slugs are byte-identical', () => {
    const set = data('object-set-cv216-16c1.json');
    expect(set.records).toHaveLength(9);
    for (const r of set.records)
      expect(objectIds(r).slug).toBe(preCv217ObjectSlug(r.nameTr, r.productKey));
  });

  it('sibling slugs are byte-identical for any name (property over a mixed corpus)', () => {
    const words = [
      'Modern',
      'Sofa',
      'Kırmızı',
      'İnci',
      'IŞIK',
      'Açık gri',
      'Çok renkli',
      'Kâse',
      'Café',
      'Øre',
      'ı',
      'İ',
      'i\u0307',
      '·',
      '/',
    ];
    for (let i = 0; i < 2000; i++) {
      const n = 1 + (i % 6);
      const name = Array.from({ length: n }, (_, j) => words[(i * 7 + j * 13) % words.length]).join(
        i % 2 ? ' ' : ', ',
      );
      expect(deriveSiblingSlug(name, `m:${i}`)).toBe(preCv217SiblingSlug(name, `m:${i}`));
    }
  });

  it('exactly the W1a 60 and W1b 44 surface slugs change, incl. the two live examples', () => {
    const changed = (file: string) =>
      data(file).records.filter(
        (r: { nameTr: string; productKey: string }) =>
          surfaceIds(r as never).slug !== preCv217SeedSlug(r.nameTr, r.productKey),
      );
    const w1a = changed('surface-set-cv216-w1a.json');
    const w1b = changed('surface-set-cv216-w1b.json');
    expect([w1a.length, w1b.length]).toEqual([60, 44]);
    const byKey = new Map(
      data('surface-set-cv216-w1b.json').records.map(
        (r: { productKey: string; nameTr: string }) => [r.productKey, r],
      ),
    );
    const slugOf = (k: string) => surfaceIds(byKey.get(k) as never).slug;
    expect(slugOf('ambientcg:tiles071')).toBe('altigen-mozaik-beyaz-0af75d35');
    expect(slugOf('ambientcg:woodfloor036')).toBe('ahsap-parke-baliksirti-acik-budakli-f7fdfd4d');
    const old = byKey.get('ambientcg:tiles071') as { nameTr: string; productKey: string };
    expect(preCv217SeedSlug(old.nameTr, old.productKey)).toBe('alt-gen-mozaik-beyaz-0af75d35');
  });

  it('re-planning the bound W1a/W1b sets after the fold is all NOOP, before and after a refold (slug not in the fingerprint)', () => {
    for (const name of ['w1a', 'w1b'] as const) {
      const loaded = loadNamedSurfaceSet(name);
      const records = loaded.set.records;
      const snapshot = (slugOf: (r: (typeof records)[number]) => string): SurfaceSnapshot => ({
        vendor: { slug: 'renoda-studyo', state: 'bound', vendorProfileId: 'v1' },
        sourceProducts: Object.fromEntries(
          records.map((r) => [
            r.productKey,
            {
              id: surfaceIds(r).sourceProductId,
              productId: surfaceIds(r).productId,
              recordSha256: recordSha256(r),
            },
          ]),
        ),
        productIds: records.map((r) => surfaceIds(r).productId),
        slugs: Object.fromEntries(records.map((r) => [slugOf(r), surfaceIds(r).productId])),
        categories: {},
      });
      const live = planSurfaceImport(
        snapshot((r) => preCv217SeedSlug(r.nameTr, r.productKey)),
        loaded,
      );
      const refolded = planSurfaceImport(
        snapshot((r) => surfaceIds(r).slug),
        loaded,
      );
      for (const plan of [live, refolded])
        expect(plan.counts).toEqual({ CREATE: 0, NOOP: records.length, CONFLICT: 0, BLOCK: 0 });
    }
  });
});
