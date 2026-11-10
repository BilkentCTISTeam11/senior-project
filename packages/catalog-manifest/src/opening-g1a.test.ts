import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  G1A_ASSET_IDS,
  G1A_LEAF_DIMS,
  G1A_LEAVES,
  G1A_LOOKS,
  G1A_LOOK_KEYS,
  g1aAssetId,
  g1aAssetParts,
  g1aDescriptionTr,
  g1aExpectedSourcesBytes,
  g1aFamilies,
  g1aFamilyKey,
  g1aNameTr,
  g1aOpeningReceipts,
  g1aPriceViolations,
  g1aReviewedPrices,
  g1aSourceRowsFromReceipts,
  g1aSourcesBytes,
  g1aSourcesDrift,
  openingFamilyIds,
  type G1aGeneratorReceipt,
  type G1aGeneratorReceiptFull,
} from './opening-delta';
import { sha256 } from './identity';
import { OPENING_FIXTURE_SET, OPENING_FIXTURE_SOURCES_SHA256 } from './fixture-policy';

const sources = () =>
  readFileSync(
    new URL('../data/selection-r2-sources/opening-sources-g1a.json', import.meta.url),
    'utf8',
  );
const receipts = (): G1aGeneratorReceipt[] =>
  G1A_ASSET_IDS.map((id) => {
    const { look, leaf } = g1aAssetParts(id)!;
    return {
      assetId: id,
      look,
      hand: 'L',
      measured: {
        outer: { ...G1A_LEAF_DIMS[leaf].outer },
        nominal: { ...G1A_LEAF_DIMS[leaf].nominal },
      },
    };
  });
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  return null;
};

describe('CV2-16g1a tables', () => {
  it('has 15 ids without a hand suffix: 5 looks x 76/86/96', () => {
    expect(G1A_ASSET_IDS).toHaveLength(15);
    expect(G1A_LOOK_KEYS).toHaveLength(5);
    expect(G1A_ASSET_IDS).toContain('kapi-duz-mese-86');
    expect(G1A_ASSET_IDS.every((id) => /^kapi-[a-z0-9-]+-(76|86|96)$/.test(id))).toBe(true);
    expect(g1aAssetParts('kapi-duz-mese-86-l')).toBeNull();
    expect(g1aAssetParts(g1aAssetId('yarimcam-beyaz', 96))).toEqual({
      look: 'yarimcam-beyaz',
      leaf: 96,
    });
  });
  it('the fixture set follows the leaf table (nominal clear size) and only yarimcam is glazed', () => {
    for (const id of G1A_ASSET_IDS) {
      const { look, leaf } = g1aAssetParts(id)!;
      expect(OPENING_FIXTURE_SET[id]).toMatchObject({
        kind: 'door',
        category: 'kapi',
        operation: 'SINGLE_LEAF',
        nominal: G1A_LEAF_DIMS[leaf].nominal,
        glazed: look === 'yarimcam-beyaz',
        sillHeight: 0,
      });
    }
  });
  it('outer minus nominal stays under the 0.20 m frame limit', () => {
    for (const leaf of G1A_LEAVES) {
      const d = G1A_LEAF_DIMS[leaf];
      expect(d.outer.width - d.nominal.width).toBeLessThanOrEqual(0.2);
      expect(d.outer.height - d.nominal.height).toBeLessThanOrEqual(0.2);
    }
  });
});

describe('CV2-16g1a sources file (generated, drift-checked)', () => {
  it('the committed file equals the recomputed bytes and is pinned', () => {
    expect(g1aSourcesDrift(sources())).toBeNull();
    expect(sources()).toBe(g1aExpectedSourcesBytes());
    expect(sha256(sources())).toBe(OPENING_FIXTURE_SOURCES_SHA256);
  });
  it('receipts rebuild exactly that file', () => {
    expect(g1aSourcesBytes(g1aSourceRowsFromReceipts(receipts()))).toBe(sources());
    // the order of the receipts does not matter
    expect(g1aSourcesBytes(g1aSourceRowsFromReceipts([...receipts()].reverse()))).toBe(sources());
  });
  it.each([
    ['a missing receipt', (r: G1aGeneratorReceipt[]) => r.slice(1)],
    ['an extra receipt', (r: G1aGeneratorReceipt[]) => [...r, { ...r[0]!, assetId: 'kapi-x-76' }]],
    ['a duplicate receipt', (r: G1aGeneratorReceipt[]) => [...r.slice(1), r[1]!]],
    [
      'a hand R receipt',
      (r: G1aGeneratorReceipt[]) => r.map((x, i) => (i ? x : { ...x, hand: 'R' })),
    ],
    [
      'a wrong look',
      (r: G1aGeneratorReceipt[]) => r.map((x, i) => (i ? x : { ...x, look: 'duz-mese' })),
    ],
    [
      'a drifted outer width',
      (r: G1aGeneratorReceipt[]) =>
        r.map((x, i) =>
          i
            ? x
            : { ...x, measured: { ...x.measured, outer: { ...x.measured.outer, width: 0.9161 } } },
        ),
    ],
    [
      'a drifted nominal height',
      (r: G1aGeneratorReceipt[]) =>
        r.map((x, i) =>
          i
            ? x
            : {
                ...x,
                measured: { ...x.measured, nominal: { ...x.measured.nominal, height: 2.0 } },
              },
        ),
    ],
  ])('refuses %s (opening_receipt_mismatch)', (_name, mutate) => {
    expect(code(() => g1aSourceRowsFromReceipts(mutate(receipts())))).toBe(
      'opening_receipt_mismatch',
    );
  });
  it('refuses any byte of drift in the file (opening_sources_drift)', () => {
    expect(g1aSourcesDrift(sources().replace('0.1537', '0.1538'))).toBe('opening_sources_drift');
    expect(g1aSourcesDrift(sources() + '\n')).toBe('opening_sources_drift');
    expect(g1aSourcesDrift(sources().replace('"hand": "L"', '"hand": "R"'))).toBe(
      'opening_sources_drift',
    );
  });
});

describe('CV2-16g1a size families', () => {
  const families = g1aFamilies();
  it('5 families of 3, ordered by width, default 86, labels unique', () => {
    expect(families).toHaveLength(5);
    for (const family of families) {
      expect(family.members.map((m) => m.leaf)).toEqual([76, 86, 96]);
      expect(family.members.map((m) => m.sortOrder)).toEqual([0, 1, 2]);
      expect(family.members.filter((m) => m.isDefault).map((m) => m.leaf)).toEqual([86]);
      expect(new Set(family.members.map((m) => m.label)).size).toBe(3);
    }
    expect(new Set(families.flatMap((f) => f.members.map((m) => m.modelId))).size).toBe(15);
  });
  it('the family key is renoda-fixture:family:<sha256("g1a:look:finish")[:32]> and differs per family', () => {
    for (const f of families)
      expect(f.familyKey).toBe(
        `renoda-fixture:family:${sha256(`g1a:${f.look}:${f.finish}`).slice(0, 32)}`,
      );
    expect(new Set(families.map((f) => f.familyKey)).size).toBe(5);
    expect(g1aFamilyKey('a', 'b')).toMatch(/^renoda-fixture:family:[a-f0-9]{32}$/);
    // amerikan6-beyaz and yarimcam-beyaz share the finish but are different looks
    expect(g1aFamilyKey('amerikan6-beyaz', 'paint-white-satin')).not.toBe(
      g1aFamilyKey('yarimcam-beyaz', 'paint-white-satin'),
    );
  });
  it('family ids are deterministic and distinct from the source row id', () => {
    const ids = openingFamilyIds(families[0]!.familyKey);
    expect(ids).toEqual(openingFamilyIds(families[0]!.familyKey));
    expect(ids.familyId).not.toBe(ids.sourceFamilyId);
  });
});

describe('CV2-16g1a prices', () => {
  const prices = () => g1aReviewedPrices();
  it('the reviewed table passes', () => {
    expect(g1aPriceViolations(prices())).toEqual([]);
    expect(prices()['kapi-lake-shaker-beyaz-96']).toBe(10000);
    expect(prices()['kapi-duz-mese-76']).toBe(4300);
  });
  it.each([
    [
      'missing',
      (p: Record<string, number>) => (delete p['kapi-duz-mese-86'], p),
      'opening_price_missing',
    ],
    [
      'extra',
      (p: Record<string, number>) => ({ ...p, 'kapi-x-76': 5000 }),
      'opening_price_unknown',
    ],
    [
      'not a multiple of 50',
      (p: Record<string, number>) => ({ ...p, 'kapi-duz-mese-86': 4525 }),
      'opening_price_invalid',
    ],
    [
      'below the band',
      (p: Record<string, number>) => ({ ...p, 'kapi-duz-mese-76': 3950 }),
      'opening_price_invalid',
    ],
    [
      'above the band',
      (p: Record<string, number>) => ({ ...p, 'kapi-lake-shaker-beyaz-96': 12050 }),
      'opening_price_invalid',
    ],
    [
      'equal across a family',
      (p: Record<string, number>) => ({ ...p, 'kapi-duz-mese-96': p['kapi-duz-mese-86']! }),
      'opening_price_not_increasing',
    ],
    [
      'decreasing across a family',
      (p: Record<string, number>) => ({ ...p, 'kapi-amerikan6-beyaz-76': 6000 }),
      'opening_price_not_increasing',
    ],
  ])('refuses a %s price', (_name, mutate, expected) => {
    expect(g1aPriceViolations(mutate(prices()))).toContain(expected);
  });
});

describe('CV2-16g1a names and copy', () => {
  it('names have no hand, the leaf in cm, and match the spec example', () => {
    expect(g1aNameTr('amerikan6-beyaz', 86)).toBe(
      'Amerikan Panel Kapı 6 Panel, Beyaz Saten — 86 cm',
    );
    for (const id of G1A_ASSET_IDS) {
      const { look, leaf } = g1aAssetParts(id)!;
      const name = g1aNameTr(look, leaf);
      expect(name).not.toMatch(/\b(Sol|Sağ)\b/);
      expect(name.endsWith(`— ${leaf} cm`)).toBe(true);
    }
    expect(
      new Set(
        G1A_ASSET_IDS.map((id) => g1aNameTr(g1aAssetParts(id)!.look, g1aAssetParts(id)!.leaf)),
      ).size,
    ).toBe(15);
    expect(() => g1aNameTr('nope', 86)).toThrow('opening_name_unmapped');
    expect(() => g1aNameTr('duz-mese', 80)).toThrow('opening_name_unmapped');
  });
  it('descriptions state leaf size, kasa 10-13, pervaz 7,5 cm, hardware, glass (yarimcam only) and the editor note', () => {
    for (const id of G1A_ASSET_IDS) {
      const { look, leaf } = g1aAssetParts(id)!;
      const text = g1aDescriptionTr(look, leaf);
      expect(text).toContain(`Kanat ölçüsü ${leaf} × 202 cm`);
      expect(text).toContain('Kasa 10-13 cm');
      expect(text).toContain('pervaz 7,5 cm');
      expect(text).toContain('Açılım yönü editörde seçilir.');
      expect(text).toMatch(/kol ve menteşe/);
      expect(text.includes('Cam:')).toBe(look === 'yarimcam-beyaz');
      expect([...text].length).toBeLessThanOrEqual(600);
      expect(text).not.toMatch(/\b(Sol|Sağ)\b/);
    }
    expect(G1A_LOOKS['yarimcam-beyaz']!.glassTr).toBe('buzlu temperli cam');
  });
});

describe('CV2-16g1a aggregated opening receipts', () => {
  const full = (): G1aGeneratorReceiptFull[] =>
    receipts().map((r) => ({
      ...r,
      blender: '4.2.3',
      imageDigest: `sha256:${'a'.repeat(64)}`,
      paramsSha256: 'b'.repeat(64),
      scriptSha256: 'c'.repeat(64),
      outputs: [{ path: `${r.assetId}.glb`, sha256: sha256(r.assetId), bytes: 10 }],
    }));
  it('builds one self-hashed OpeningReceipt per asset, sorted, bound to the GLB sha', () => {
    const out = g1aOpeningReceipts(full());
    expect(out.receipts.map((r) => r.assetId)).toEqual([...G1A_ASSET_IDS].sort());
    for (const r of out.receipts) {
      expect(r.outputGlbSha256).toBe(sha256(r.assetId));
      expect(r.inputGlbSha256).toBeNull();
      expect(r.image).toBe('renoda/blender:4.2.3');
      expect(r.receiptSha256).toMatch(/^[a-f0-9]{64}$/);
    }
    expect(g1aOpeningReceipts([...full()].reverse())).toEqual(out);
  });
  it('takes the image from the receipt blender version and refuses dry-run receipts', () => {
    const other = full().map((r) => ({ ...r, blender: '4.3.0' }));
    expect(g1aOpeningReceipts(other).receipts[0]!.image).toBe('renoda/blender:4.3.0');
    const dry = full();
    dry[0] = { ...dry[0]!, dryRun: true };
    expect(code(() => g1aOpeningReceipts(dry))).toBe('opening_receipt_dry_run');
    const local = full();
    local[1] = { ...local[1]!, imageDigest: 'local-dry-run' };
    expect(code(() => g1aOpeningReceipts(local))).toBe('opening_receipt_dry_run');
  });
  it('refuses a receipt without exactly one GLB output', () => {
    const bad = full();
    bad[0] = { ...bad[0]!, outputs: [] };
    expect(code(() => g1aOpeningReceipts(bad))).toBe('opening_receipt_mismatch');
  });
});
