import { describe, expect, it } from 'vitest';
import type { EditorProduct } from './editor.api';
import { guestsOf } from './guests';
import { bedOf, duvetOf, loadBedding, pillow1, pillow2, state } from './bedding.fixtures';

/**
 * CV2-24 §4.3: the six dressed sets. Offsets from the depth contract on the bed's bbox: pillows centre at `bbox.zmin + 0.10 + 0.25`
 * (`BED_HEAD_ZONE_OFFSET` plus half the 0.50 pillow depth), the duvet foot edge at `bbox.zmax` (centre at `bbox.zmax - 0.66`).
 * `addBundle` is not touched by 66-D (no pick, no layering): the offsets alone must keep the members disjoint and supported.
 */
// `depth` is the bed's bbox depth: mattress length plus a 4-8 cm headboard (CV2-24 §4.1), so a 190 bed leaves the 1-6 cm gap before the duvet.
const SETS = [
  { name: 'baza-kapitone gri 160x200', width: 160, depth: 2.05, pillow: pillow2 },
  { name: 'baza-kapitone bej 180x200', width: 180, depth: 2.05, pillow: pillow2 },
  { name: 'ahşap meşe 160x200', width: 160, depth: 2.05, pillow: pillow2 },
  { name: 'metal siyah 140x190', width: 140, depth: 1.95, pillow: pillow2 },
  { name: 'döşemeli adaçayı 160x200', width: 160, depth: 2.05, pillow: pillow2 },
  { name: 'ahşap ceviz 90x190', width: 90, depth: 1.95, pillow: pillow1 },
] as const;

describe('task 66-D part 2: the six CV2-24 sets still place through addBundle', () => {
  for (const set of SETS)
    it(`${set.name}: all three members placed, bound to the bed, no ITEM_OVERLAP, guests on the seat plane`, () => {
      loadBedding([]);
      const bed: EditorProduct = bedOf(set.width, { id: `set-bed-${set.name}`, depth: set.depth, familyId: undefined });
      state().addProducts([bed]);
      const member = (product: EditorProduct, offsetZ: number) => ({ offsetX: 0, offsetY: 0, offsetZ, rotationDelta: 0, product });
      const bundle: EditorProduct = {
        ...bedOf(set.width), id: 'set', slug: 'set', name: set.name, isBundle: true, anchorType: 'FLOOR',
        bundleMembers: [
          member(bed, 0),
          member(duvetOf(set.width), set.depth / 2 - 0.66),
          member(set.pillow, -set.depth / 2 + 0.1 + 0.25),
        ],
      };
      const result = state().addBundle(bundle);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value).toHaveLength(3);
      const bedId = result.value[0]!;
      const onBed = guestsOf(state().scene!, bedId);
      expect(onBed.map((g) => g.productId).sort()).toEqual([`duvet-${set.width}`, set.pillow.id].sort());
      // seat plane = 0.45 of the 1.1 m model height; neither guest is lifted
      for (const guest of onBed) expect(guest.position.y).toBeCloseTo(0.495, 6);
      const issues = state().validation!.issues;
      expect(issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
      expect(issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    });
});
