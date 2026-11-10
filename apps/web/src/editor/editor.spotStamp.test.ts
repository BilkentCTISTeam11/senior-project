import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SPOT_PRODUCT_ID, SPOT_ASSET_BY_PRODUCT_ID } from '@keyif/scene-engine';
import { emptyScene, type FixtureLight, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { loadScene, product, sceneOf, state } from './recessTestKit';
import { withSpotStamp } from './spotStamp';

/** CV2-20 20d (14.7): the placement snapshot. A beam only, only when the product's beam differs from the legacy look. */
const idOf = (asset: string) => Object.entries(SPOT_ASSET_BY_PRODUCT_ID).find(([, a]) => a === asset)![0];
const spotOf = (id: string, extra: Partial<EditorProduct> = {}) =>
  product(id, {
    anchorType: 'CEILING',
    allowedAnchors: ['CEILING'],
    fixtureType: 'SPOT',
    categorySlug: 'spot',
    width: 0.09,
    depth: 0.09,
    height: 0.1,
    ...extra,
  });
const slim = spotOf(DEFAULT_SPOT_PRODUCT_ID);
const cylinder = spotOf(idOf('spot-cyl-75'));
const deep = spotOf(idOf('spot-recd-75'));
const unmapped = spotOf('unmapped-spot');
const chandelier = product('chandelier', {
  anchorType: 'CEILING',
  allowedAnchors: ['CEILING'],
  fixtureType: 'CHANDELIER',
  width: 0.5,
  depth: 0.5,
  height: 0.5,
});
const entries = () => state().scene!.lighting.fixtures ?? [];
const entryOf = (id: string) => entries().find((e) => e.itemId === id);

beforeEach(() => {
  loadScene(sceneOf([]), [slim, cylinder, deep, unmapped, chandelier]);
});

describe('addItem stamps the beam of a product whose own beam is not the legacy 100', () => {
  it('a cylinder (60 degrees) gets {beam: 60} and nothing else', () => {
    const result = state().addItem(cylinder, { x: 2, z: 2 });
    expect(result.ok).toBe(true);
    const id = state().scene!.items[0]!.id;
    expect(entryOf(id)).toEqual({ itemId: id, on: true, intensity: 1, beam: 60 });
    expect(entryOf(id)!.colorTemp).toBeUndefined();
  });

  it('the deep recessed spot (60) too; one commit, one undo step', () => {
    const before = state().past.length;
    state().addItem(deep, { x: 2, z: 2 });
    expect(state().past.length).toBe(before + 1);
    expect(entries()[0]).toMatchObject({ beam: 60 });
    state().undo();
    expect(state().scene!.items).toHaveLength(0);
    expect(entries()).toHaveLength(0);
  });

  it('the 100 degree slim spot, an unmapped spot and a chandelier get NO entry (a blanket stamp would freeze them for the AI)', () => {
    state().addItem(slim, { x: 1, z: 1 });
    state().addItem(unmapped, { x: 2, z: 2 });
    state().addItem(chandelier, { x: 3, z: 3 });
    expect(state().scene!.items).toHaveLength(3);
    expect(state().scene!.lighting.fixtures).toBeUndefined();
  });
});

describe('addBundle stamps each member', () => {
  it('a bundle of a cylinder and a slim spot: only the cylinder gets an entry', () => {
    const bundle = product('set', {
      isBundle: true,
      anchorType: 'FLOOR',
      bundleMembers: [cylinder, slim].map((m, i) => ({ offsetX: i, offsetY: 0, offsetZ: 0, rotationDelta: 0, product: m })),
    });
    expect(state().addBundle(bundle).ok).toBe(true);
    const [first, second] = state().scene!.items;
    expect(entryOf(first!.id)).toMatchObject({ beam: 60 });
    expect(entryOf(second!.id)).toBeUndefined();
  });
});

describe('replaceItem and swapFamilyMember keep or drop the previous look (never silently)', () => {
  const place = (p: EditorProduct, fixtures: FixtureLight[] = []) => {
    const scene: SceneDocument = {
      ...emptyScene('r'),
      items: [
        {
          id: 'spot',
          productId: p.id,
          variantId: null,
          assetVersion: 1,
          position: { x: 3, y: 2.9, z: 3 },
          rotationY: 0,
          anchor: 'CEILING',
          origin: 'MANUAL',
        },
      ],
      lighting: { preset: 'DAYLIGHT', fixtureItemId: null, ...(fixtures.length ? { fixtures } : {}) },
    };
    loadScene(scene, [slim, cylinder, deep, unmapped, chandelier]);
  };

  it('keeps a beam and an optic the new product takes', () => {
    place(slim, [{ itemId: 'spot', on: true, intensity: 1, beam: 36, optic: 'OPAL' }]);
    expect(state().replaceItem('spot', cylinder).ok).toBe(true);
    expect(entryOf('spot')).toMatchObject({ beam: 36, optic: 'OPAL' });
    expect(state().placementNotice).toBeNull();
  });

  it('drops what the new product does not take and raises the notice', () => {
    place(slim, [{ itemId: 'spot', on: true, intensity: 1, beam: 100, optic: 'OPAL' }]);
    expect(state().replaceItem('spot', deep).ok).toBe(true);
    // The deep family has no OPAL and no 100 degree beam: its own 60 degrees is stamped instead.
    expect(entryOf('spot')).toEqual({ itemId: 'spot', on: true, intensity: 1, beam: 60 });
    expect(state().placementNotice).toBe('editor.opticNotAccepted');
  });

  it('drops an optic on a product without a spec; its beam stays (any beam is allowed there)', () => {
    place(slim, [{ itemId: 'spot', on: true, intensity: 1, beam: 45, optic: 'OPAL' }]);
    state().replaceItem('spot', unmapped);
    expect(entryOf('spot')).toEqual({ itemId: 'spot', on: true, intensity: 1, beam: 45 });
    expect(state().placementNotice).toBe('editor.opticNotAccepted');
  });

  it('a legacy item with no entry swapped to a cylinder gets the cylinder beam, to an unmapped spot nothing', () => {
    place(slim);
    state().replaceItem('spot', cylinder);
    expect(entryOf('spot')).toMatchObject({ beam: 60 });
    place(slim);
    state().replaceItem('spot', unmapped);
    expect(state().scene!.lighting.fixtures).toBeUndefined();
  });

  it('a beam equal to the OLD product\'s own beam counts as stamped: cylinder 60 swapped to slim keeps nothing', () => {
    place(cylinder, [{ itemId: 'spot', on: true, intensity: 1, beam: 60 }]);
    state().replaceItem('spot', slim);
    expect(entryOf('spot')).toEqual({ itemId: 'spot', on: true, intensity: 1 });
    expect(state().placementNotice).toBeNull(); // the user chose nothing, so nothing was dropped
  });

  it('...and is restamped from the new product: slim 100 swapped to a cylinder gets 60; a chosen beam still stays', () => {
    place(slim, [{ itemId: 'spot', on: true, intensity: 1, beam: 100 }]);
    state().replaceItem('spot', cylinder);
    expect(entryOf('spot')).toMatchObject({ beam: 60 });
    place(cylinder, [{ itemId: 'spot', on: true, intensity: 1, beam: 36 }]);
    state().replaceItem('spot', slim);
    expect(entryOf('spot')).toMatchObject({ beam: 36 });
  });

  it('a cone the user set by hand (legacy angle) is not replaced by the new product\'s beam', () => {
    place(slim, [{ itemId: 'spot', on: true, intensity: 1, angle: 30 }]);
    state().replaceItem('spot', cylinder);
    expect(entryOf('spot')).toEqual({ itemId: 'spot', on: true, intensity: 1, angle: 30 });
  });

  it('a spot swapped for a non-spot loses its beam and optic silently', () => {
    place(slim, [{ itemId: 'spot', on: true, intensity: 1, beam: 36, optic: 'OPAL' }]);
    state().replaceItem('spot', chandelier);
    expect(entryOf('spot')).toEqual({ itemId: 'spot', on: true, intensity: 1 });
    expect(state().placementNotice).toBeNull();
  });
});

describe('swapFamilyMember notices (CV2-20)', () => {
  const family = { familyId: 'fam', familyAxis: 'SIZE' } as const;
  const famSlim = { ...slim, ...family };
  const famCyl = { ...cylinder, ...family };
  const famDeep = { ...deep, ...family };
  const placeSpot = (p: EditorProduct, fixtures: FixtureLight[]) => {
    const scene: SceneDocument = {
      ...emptyScene('r'),
      items: [{ id: 'spot', productId: p.id, variantId: null, assetVersion: 1, position: { x: 3, y: 2.9, z: 3 }, rotationY: 0, anchor: 'CEILING', origin: 'MANUAL' }],
      lighting: { preset: 'DAYLIGHT', fixtureItemId: null, fixtures },
    };
    loadScene(scene, [famSlim, famCyl, famDeep]);
  };

  it('a swap that drops an optic keeps that notice (a size notice does not overwrite it) and one undo restores the optic', () => {
    placeSpot(famSlim, [{ itemId: 'spot', on: true, intensity: 1, beam: 36, optic: 'OPAL' }]);
    const result = state().swapFamilyMember('spot', famDeep);
    expect(result.ok).toBe(true);
    expect(entryOf('spot')).toEqual({ itemId: 'spot', on: true, intensity: 1, beam: 36 });
    expect(state().placementNotice).toBe('editor.opticNotAccepted');
    state().undo();
    expect(entryOf('spot')).toMatchObject({ beam: 36, optic: 'OPAL' });
    expect(state().scene!.items[0]!.productId).toBe(famSlim.id);
  });

  it('a swap that drops nothing raises no optic notice', () => {
    placeSpot(famSlim, [{ itemId: 'spot', on: true, intensity: 1, beam: 36, optic: 'OPAL' }]);
    state().swapFamilyMember('spot', famCyl);
    expect(state().placementNotice).not.toBe('editor.opticNotAccepted');
  });
});

describe('loading, normalising and default spots never add beam or optic (14.7)', () => {
  it('loading a legacy design keeps its fixtures byte for byte', () => {
    const legacy: SceneDocument = {
      ...emptyScene('r'),
      items: [
        { id: 'a', productId: cylinder.id, variantId: null, assetVersion: 1, position: { x: 2, y: 2.9, z: 2 }, rotationY: 0, anchor: 'CEILING', origin: 'MANUAL' },
      ],
      lighting: { preset: 'DAYLIGHT', fixtureItemId: null, fixtures: [{ itemId: 'a', on: true, intensity: 1, colorTemp: 2700, angle: 40 }] },
    };
    loadScene(legacy, [cylinder]);
    expect(state().scene!.lighting.fixtures).toEqual([{ itemId: 'a', on: true, intensity: 1, colorTemp: 2700, angle: 40 }]);
  });
});

describe('withSpotStamp', () => {
  it('returns the very same scene when there is nothing to write', () => {
    const scene = sceneOf([]);
    expect(withSpotStamp(scene, 'x', slim).scene).toBe(scene);
    expect(withSpotStamp(scene, 'x', chandelier).scene).toBe(scene);
  });
});
