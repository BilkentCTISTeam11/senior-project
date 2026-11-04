import { beforeEach, describe, expect, it } from 'vitest';
import {
  countedPlacements,
  DEFAULT_SPOT_PRODUCT_ID,
  defaultSpotLayout,
  fixtureOn,
  isDefaultSpot,
  litFixtureIds,
  lightBudget,
  summarizeCost,
  type PricedProduct,
} from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { capturedReplaceRefusal } from './editor.store';
import { placeDecision } from './usePlaceProduct';
import { loadScene, product, room, sceneOf, state } from './recessTestKit';
import { fixtureDimsOf } from './three/fixtureLights';

/** CV2-16c2 §2.4/§2.5: the default spots in the editor store. */
const spot = product(DEFAULT_SPOT_PRODUCT_ID, {
  name: 'Sıva Üstü İnce LED Spot Ø100',
  anchorType: 'CEILING',
  fixtureType: 'SPOT',
  categorySlug: 'spot',
  width: 0.1,
  depth: 0.1,
  height: 0.035,
  price: 250,
});
const otherSpot = product('other-spot', {
  anchorType: 'CEILING',
  fixtureType: 'SPOT',
  categorySlug: 'spot',
  width: 0.09,
  depth: 0.09,
  height: 0.1,
  familyId: 'fam',
  familyAxis: 'COLOUR',
});
const chair = product('chair', { anchorType: 'FLOOR', width: 0.5, depth: 0.5, height: 0.9 });
const layout = defaultSpotLayout(room);
const spots = () => state().scene!.items.filter((item) => isDefaultSpot(state().scene!, item));

beforeEach(() => {
  loadScene(sceneOf([]), [chair, otherSpot]);
});

describe('addDefaultSpots', () => {
  it('places the layout flush under the ceiling in ONE commit, lamps at 3000 K, listed and switched on', () => {
    const before = state().past.length;
    expect(state().addDefaultSpots(spot, layout.points)).toBe(layout.points.length);
    expect(state().past.length).toBe(before + 1);
    const scene = state().scene!;
    expect(scene.items).toHaveLength(layout.points.length);
    expect(
      scene.items.every(
        (i) => i.anchor === 'CEILING' && Math.abs(i.position.y - (3 - 0.035)) < 1e-9,
      ),
    ).toBe(true);
    expect(scene.items.map((i) => [i.position.x, i.position.z])).toEqual(layout.points);
    expect(scene.lighting.defaultSpotIds).toEqual(scene.items.map((i) => i.id));
    expect(scene.lighting.defaultSpotsOn).toBe(true);
    expect(scene.lighting.fixtures).toEqual(
      scene.items.map((i) => ({ itemId: i.id, on: true, intensity: 1, colorTemp: 3000 })),
    );
    expect(state().products[DEFAULT_SPOT_PRODUCT_ID]).toBe(spot);
    expect(state().validation?.ok).toBe(true);
    state().undo();
    expect(state().scene!.items).toHaveLength(0);
  });

  it('places nothing without a model or points', () => {
    expect(state().addDefaultSpots({ ...spot, asset: null }, layout.points)).toBe(0);
    expect(state().addDefaultSpots(spot, [])).toBe(0);
    expect(state().scene!.items).toHaveLength(0);
  });
});

describe('pruning, switch and shortcut', () => {
  beforeEach(() => {
    state().addDefaultSpots(spot, layout.points);
  });

  it('removing a spot drops its id', () => {
    const [first] = state().scene!.items;
    state().removeItem(first!.id);
    expect(state().scene!.lighting.defaultSpotIds).not.toContain(first!.id);
    expect(spots()).toHaveLength(layout.points.length - 1);
  });

  it('replacing a spot (and a family swap, which replaces in place) drops its id', () => {
    const [first, second] = state().scene!.items;
    expect(state().replaceItem(first!.id, otherSpot).ok).toBe(true);
    expect(state().scene!.lighting.defaultSpotIds).not.toContain(first!.id);
    // A swap to a sibling of the default spot's family uses the same replacement.
    const familySpot = { ...spot, familyId: 'fam', familyAxis: 'COLOUR' as const };
    state().addProducts([familySpot]);
    expect(state().swapFamilyMember(second!.id, otherSpot, familySpot).ok).toBe(true);
    expect(state().scene!.lighting.defaultSpotIds).not.toContain(second!.id);
    expect(spots()).toHaveLength(layout.points.length - 2);
  });

  it('removing every listed spot drops both keys', () => {
    for (const item of [...state().scene!.items]) state().removeItem(item.id);
    expect(state().scene!.lighting.defaultSpotIds).toBeUndefined();
    expect(state().scene!.lighting.defaultSpotsOn).toBeUndefined();
  });

  it('the switch is one commit; off keeps the spots (priced) but dark; "all lamps on" leaves it off', () => {
    const before = state().past.length;
    state().setDefaultSpotsOn(false);
    expect(state().past.length).toBe(before + 1);
    const scene = state().scene!;
    expect(scene.lighting.defaultSpotsOn).toBe(false);
    expect(scene.items.every((item) => !fixtureOn(scene, item))).toBe(true);
    const lit = litFixtureIds({
      room,
      scene,
      fixtures: fixtureDimsOf(state().products),
      budget: lightBudget('desktop'),
    });
    expect(lit.size).toBe(0);
    state().setAllFixturesOn(true);
    expect(state().scene!.lighting.defaultSpotsOn).toBe(false);
    expect(state().scene!.items.every((item) => !fixtureOn(state().scene!, item))).toBe(true);
    // Switched-off default spots stay in the cost.
    const priced = new Map<string, PricedProduct>(
      Object.values(state().products).map((p) => [
        p.id,
        {
          productId: p.id,
          name: p.name,
          price: p.price,
          currency: p.currency,
          vendor: p.vendor,
          variants: [],
        },
      ]),
    );
    const cost = summarizeCost(state().scene!, priced, room);
    expect(cost.lines).toHaveLength(layout.points.length);
    expect(cost.total).toBe(layout.points.length * 250);
    // Switching back on is another commit; switching to the same state is not.
    const settled = state().past.length;
    state().setDefaultSpotsOn(false);
    expect(state().past.length).toBe(settled);
    state().setDefaultSpotsOn(true);
    expect(state().past.length).toBe(settled + 1);
    expect(state().scene!.items.every((item) => fixtureOn(state().scene!, item))).toBe(true);
  });

  it('"all lamps off" leaves held-off default spots alone; switching them on clears their own off', () => {
    const lamp = product('lamp', {
      anchorType: 'CEILING',
      fixtureType: 'PENDANT',
      width: 0.3,
      depth: 0.3,
      height: 0.4,
    });
    state().addItem(lamp, { x: 2, z: 2 });
    const [first] = state().scene!.items;
    state().setFixtureLight(first!.id, { on: false });
    state().setDefaultSpotsOn(false);
    const spotEntries = () =>
      state().scene!.lighting.fixtures!.filter((f) => f.itemId !== state().scene!.items.at(-1)!.id);
    const before = JSON.stringify(spotEntries());
    state().setAllFixturesOn(false);
    // Only the pendant was switched; the default spots' own entries are untouched.
    expect(JSON.stringify(spotEntries())).toBe(before);
    const pendantId = state().scene!.items.at(-1)!.id;
    expect(state().scene!.lighting.fixtures!.find((f) => f.itemId === pendantId)?.on).toBe(false);
    // On again: every default spot shines, the one switched off by itself too, in one commit.
    const past = state().past.length;
    state().setDefaultSpotsOn(true);
    expect(state().past.length).toBe(past + 1);
    expect(spots().every((item) => fixtureOn(state().scene!, item))).toBe(true);
  });

  it('the shortcut removes every default spot in one commit and leaves other items', () => {
    state().addItem(chair, { x: 1, z: 1 });
    const before = state().past.length;
    state().removeDefaultSpots();
    expect(state().past.length).toBe(before + 1);
    expect(state().scene!.items.map((i) => i.productId)).toEqual(['chair']);
    expect(state().scene!.lighting.defaultSpotIds).toBeUndefined();
    expect(state().scene!.lighting.fixtures).toEqual([]);
    state().undo();
    expect(spots()).toHaveLength(layout.points.length);
  });
});

describe('every quota entry point counts default spots as free (§2.5)', () => {
  it('N default spots + (limit − 1) others leave exactly one placement', () => {
    const limit = 3;
    state().addDefaultSpots(spot, layout.points);
    const others: PlacedItem[] = Array.from({ length: limit - 1 }, (_, i) => ({
      id: `chair-${i}`,
      productId: 'chair',
      variantId: null,
      assetVersion: 1,
      position: { x: 1 + i, y: 0, z: 1 },
      rotationY: 0,
      anchor: 'FLOOR',
      origin: 'MANUAL',
    }));
    state().commit((s) => ({ ...s, items: [...s.items, ...others] }));
    const scene = state().scene!;
    expect(scene.items.length).toBe(layout.points.length + limit - 1);
    const counted = countedPlacements(scene, room);
    expect(counted).toBe(limit - 1);
    // Catalogue add / bundle (CatalogSheet `atLimit`, before and after its fetch) and the `place` intent use the same count.
    expect(counted >= limit).toBe(false);
    expect(placeDecision(chair, counted, limit)).toBe('place');
    // The captured replace check.
    const captured = {
      ...room,
      capturedObjects: [
        {
          id: 'scan',
          category: 'furniture.chair',
          anchor: 'FLOOR' as const,
          width: 0.5,
          depth: 0.5,
          height: 0.9,
          position: { x: 4, y: 0, z: 4 },
          rotationY: 0,
          visible: true,
          userCorrected: false,
        },
      ],
    };
    expect(capturedReplaceRefusal({ room: captured, scene }, 'scan', chair, limit)).toBeNull();
    // One more counted item reaches the limit everywhere.
    const full = { ...scene, items: [...scene.items, { ...others[0]!, id: 'chair-x' }] };
    expect(placeDecision(chair, countedPlacements(full, room), limit)).toBe('quota');
    expect(capturedReplaceRefusal({ room: captured, scene: full }, 'scan', chair, limit)).toBe(
      'editor.placementLimit',
    );
    // Without the exemption (an old client stripped the list) the same scene is far over the limit.
    const stripped = { ...scene, lighting: { ...scene.lighting, defaultSpotIds: undefined } };
    expect(countedPlacements(stripped, room)).toBe(scene.items.length);
  });
});
