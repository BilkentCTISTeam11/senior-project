import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { perfBudget } from '../testing/perfBudget';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { better, counts, hasImportance, importanceOf } from './importance';
import { keepNoLossRetry, keepWithImportance, pinnedDrift, solveLayout } from './solve';
import type { LayoutInput, LayoutRequest, LayoutResult } from './types';

/**
 * AI-07 E10a1 (spec 3.1, 3.2, 4.2): the optional importance contract on `LayoutRequest`. The retries read it from E10b on
 * (`noLoss.test.ts`); an input without the fields solves exactly as E9.
 */

const load = (key: string): LayoutInput => {
  const raw = JSON.parse(readFileSync(join(__dirname, '__fixtures__', `e9-${key}.json`), 'utf8'));
  return { ...raw, products: new Map(raw.products), fixtures: new Map(raw.fixtures) };
};
const withImportance = (
  input: LayoutInput,
  of: (r: LayoutRequest, i: number) => Pick<LayoutRequest, 'priority' | 'essential'>,
): LayoutInput => ({ ...input, requests: input.requests.map((r, i) => ({ ...r, ...of(r, i) })) });
/** `result` without the given items (placed and scene), as another solve could have returned it. */
const without = (result: LayoutResult, ids: readonly string[]): LayoutResult => ({
  ...result,
  placed: result.placed.filter((i) => !ids.includes(i.id)),
  scene: { ...result.scene, items: result.scene.items.filter((i) => !ids.includes(i.id)) },
});

describe('AI-07 E10a1 importance contract', () => {
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'TEMPLATE',
    originClass: 'C',
    floorPolygon: [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ],
    ceilingHeight: 2.8,
    openings: [],
  });
  const box = { productId: 'box', width: 1, depth: 0.5, height: 0.8, anchorType: 'FLOOR' as const };
  const base = (extra: Record<string, unknown> = {}): LayoutInput =>
    ({
      room,
      scene: emptyScene('e10a1'),
      products: new Map([['box', box]]),
      fixtures: new Map(),
      requests: [{ itemId: 'a', productId: 'box', variantId: null, assetVersion: 1, anchor: 'FLOOR', ...extra }],
      relations: { items: [{ item: 'a' }] },
    }) as LayoutInput;

  it('the request schema accepts both shapes and rejects an out-of-range priority or a non-boolean flag', () => {
    expect(solveLayout(base()).status).toBe('COMPLETE');
    expect(solveLayout(base({ priority: 0, essential: false })).status).toBe('COMPLETE');
    expect(solveLayout(base({ priority: 5 })).status).toBe('COMPLETE');
    expect(solveLayout(base({ essential: true })).status).toBe('COMPLETE');
    for (const bad of [{ priority: 6 }, { priority: -1 }, { priority: 2.5 }, { essential: 'yes' }, { importance: 1 }]) {
      const r = solveLayout(base(bad));
      expect(r.status).toBe('INVALID_INPUT');
      expect(r.unplaced).toEqual([{ itemId: 'a', reason: 'INVALID_RELATION', issueCodes: ['INVALID_DOCUMENT'] }]);
    }
  });

  it('presence and partial-presence defaults: a missing priority reads 5, a missing flag essential', () => {
    const input = base();
    input.requests.push(
      { itemId: 'b', productId: 'box', variantId: null, assetVersion: 1, anchor: 'FLOOR', priority: 2 },
      { itemId: 'c', productId: 'box', variantId: null, assetVersion: 1, anchor: 'FLOOR', essential: false },
    );
    expect(hasImportance(base())).toBe(false);
    expect(hasImportance(input)).toBe(true);
    expect(hasImportance(base({ essential: false }))).toBe(true);
    expect([...importanceOf(input)]).toEqual([
      ['a', { priority: 5, essential: true }],
      ['b', { priority: 2, essential: true }],
      ['c', { priority: 5, essential: false }],
    ]);
  });

  it('counts is [essential, p5..p0, total] over placed requests; better is lexicographic', () => {
    const input = {
      requests: [
        { itemId: 'e', productId: 'box', variantId: null, assetVersion: 1, anchor: 'FLOOR', priority: 3, essential: true },
        { itemId: 'p4', productId: 'box', variantId: null, assetVersion: 1, anchor: 'FLOOR', priority: 4, essential: false },
        { itemId: 'p0', productId: 'box', variantId: null, assetVersion: 1, anchor: 'FLOOR', priority: 0, essential: false },
      ] as LayoutRequest[],
    };
    const placed = (...ids: string[]) => ({ placed: ids.map((id) => ({ id })) }) as unknown as LayoutResult;
    expect(counts(input, placed('e', 'p4', 'p0', 'scene-item'))).toEqual([1, 0, 1, 1, 0, 0, 1, 3]);
    expect(counts(input, placed())).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    // Review finding 6: an unvalidated fractional or out-of-range priority is rounded and clamped, never a stray index.
    const odd = { requests: [{ ...input.requests[1]!, priority: 3.6 }, { ...input.requests[2]!, priority: 9 }] };
    expect(counts(odd, placed('p4', 'p0'))).toEqual([0, 1, 1, 0, 0, 0, 0, 2]);
    // One more essential beats any number of non-essentials; then the higher priority; equal vectors are not better.
    expect(better(counts(input, placed('e')), counts(input, placed('p4', 'p0')))).toBe(true);
    expect(better(counts(input, placed('p4')), counts(input, placed('p0')))).toBe(true);
    expect(better(counts(input, placed('p0')), counts(input, placed('p4')))).toBe(false);
    expect(better(counts(input, placed('e')), counts(input, placed('e')))).toBe(false);
  });

  it('with every field set the first solve reports the same preference outcome and promoted count, and the solve is deterministic', { timeout: perfBudget(30_000) }, () => {
    // E10a1 asserted byte identity here; since E10b the retries read the fields, so only the first (preference) solve, which
    // never reads them, is compared. Byte identity without the fields is the replay gate (spec 4.8) and `noLoss.test.ts`.
    for (const key of ['nl-c31', 'nl-b10', 'nl-b23', 'e9e-c34']) {
      const input = load(key);
      const plain = solveLayout(input);
      const marked = withImportance(input, (_r, i) => ({ priority: i % 6, essential: i % 2 === 0 }));
      expect(hasImportance(marked)).toBe(true);
      const result = solveLayout(marked);
      expect(result.search.preferenceResolve).toEqual(plain.search.preferenceResolve);
      expect(result.search.noLossRetry?.promoted).toBe(plain.search.noLossRetry?.promoted);
      expect(JSON.stringify(solveLayout(structuredClone(marked)))).toBe(JSON.stringify(result));
    }
  });

  describe('keepWithImportance (spec 3.2)', () => {
    // b10: bed s1, nightstands s2-1/s2-2 `beside` it (model point relations), rug s4, curtain s7, lamps s8-* on the nightstands
    // (the wardrobe s3 finds no room). `first` lacks the curtain; `candidate` places it but gives up nightstand s2-1 and its lamp.
    const input = load('nl-b10');
    const full = solveLayout(input);
    const curtain = 'ai-ca8daad6e6-s7';
    const nightstand = 'ai-ca8daad6e6-s2-1';
    const lamp = 'ai-ca8daad6e6-s8-1';
    const first = without(full, [curtain]);
    const candidate = without(full, [nightstand, lamp]);
    const marked = (essentials: readonly string[]) =>
      withImportance(input, (r) => ({ priority: 3, essential: essentials.includes(r.itemId) }));

    it('fixture: the full solve places the curtain, the nightstand and its lamp', () => {
      for (const id of [curtain, nightstand, lamp]) expect(full.placed.some((i) => i.id === id)).toBe(true);
    });

    it('without importance it is the E9 rule', () => {
      expect(keepNoLossRetry(input, first, candidate)).toBe(false);
      expect(keepWithImportance(input, first, candidate)).toBe(false);
      expect(keepWithImportance(input, first, full)).toBe(keepNoLossRetry(input, first, full));
    });

    it('a non-essential pinned nightstand and its lamp are given up for an essential curtain (owner decision 3)', () => {
      expect(keepWithImportance(marked([curtain]), first, candidate)).toBe(true);
      // The pinned-drift veto is limited to essentials in that branch: the dropped nightstand is no essential.
      expect(pinnedDrift(input, candidate, first, true)).toBe(true);
      expect(pinnedDrift(input, candidate, first, true, (id) => id === curtain)).toBe(false);
    });

    it('an essential is never given up, and without an essential gain the E9 rule decides', () => {
      // The nightstand is essential too: the candidate loses it.
      expect(keepWithImportance(marked([curtain, nightstand]), first, candidate)).toBe(false);
      // The curtain is not essential: no essential gain, so the E9 rule (a loss in count) rejects it.
      expect(keepWithImportance(marked([]), first, candidate)).toBe(false);
      // Partial presence: an unmarked request is essential.
      const partial = { ...input, requests: input.requests.map((r) => (r.itemId === curtain ? { ...r, essential: true } : r)) };
      expect(keepWithImportance(partial, first, candidate)).toBe(false);
      // Placing the curtain on top of everything is kept either way.
      expect(keepWithImportance(marked([curtain]), first, full)).toBe(true);
      expect(keepWithImportance(marked([]), first, full)).toBe(keepNoLossRetry(input, first, full));
    });
  });
});
