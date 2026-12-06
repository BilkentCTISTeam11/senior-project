import { itemDims, validateConstraints } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import { BASE_SCENE, PRODUCTS, USER } from './__fixtures__/alternatives-world';
import { isLayoutPresetId, isLayoutProfileId, LAYOUT_PRESET_IDS, LAYOUT_PRESETS, LAYOUT_PROFILE_IDS, layoutProfile } from './layout-alternatives.presets';

const input = { baseVersion: 7, scene: BASE_SCENE, products: PRODUCTS };

describe('layout presets (server-authored constraints)', () => {
  it('every preset yields valid, server-sourced constraints bound to the design revision and the current layout', () => {
    for (const id of LAYOUT_PRESET_IDS) {
      const { constraints, movable } = LAYOUT_PRESETS[id](input);
      expect(validateConstraints(constraints).ok, id).toBe(true);
      expect(constraints).toMatchObject({ source: 'server', baseRevision: '7' });
      expect(constraints.baselineFingerprint.length).toBeGreaterThan(10);
      expect([...constraints.movementScopeIds].sort()).toEqual([...movable].sort());
      // scope and protection partition the items: nothing is both movable and protected
      expect(constraints.protectedObjectIds.filter((p) => movable.includes(p))).toEqual([]);
    }
  });

  it('free moves every free floor item; protect-seating keeps the sofa and armchair; scope-living leaves non-living items alone', () => {
    expect([...LAYOUT_PRESETS.free(input).movable].sort()).toEqual(['arm', 'coffee', 'lamp', 'sofa', 'unit']);
    const seat = LAYOUT_PRESETS['protect-seating'](input);
    expect(seat.constraints.protectedObjectIds).toEqual(expect.arrayContaining(['sofa', 'arm']));
    expect(seat.movable).not.toContain('sofa');
    expect(itemDims(BASE_SCENE.items[0]!, PRODUCTS)?.categorySlug).toBe('kanepe');
    const dining = { ...input, scene: { ...BASE_SCENE, items: [...BASE_SCENE.items, { ...BASE_SCENE.items[0]!, id: 'wardrobe', productId: 'sofa' }] } };
    expect(LAYOUT_PRESETS['scope-living'](dining).movable).toContain('wardrobe'); // same product slug: living
  });

  it('allowlists ids and builds only validated fixture profiles owned by the caller', () => {
    expect(isLayoutPresetId('free')).toBe(true);
    expect(isLayoutPresetId('constraints')).toBe(false);
    expect(isLayoutProfileId('fixture-symmetric')).toBe(true);
    expect(isLayoutProfileId({ balance: 1 })).toBe(false);
    for (const id of LAYOUT_PROFILE_IDS) {
      const { profile, ref } = layoutProfile(id, USER);
      expect(profile.ownerId).toBe(USER);
      expect(ref).toMatchObject({ id, revision: 1 });
      expect(ref.hash).toMatch(/^[0-9a-f]+$/);
    }
  });
});
