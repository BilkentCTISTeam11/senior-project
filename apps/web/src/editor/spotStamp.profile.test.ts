import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { withSpotStamp } from './spotStamp';
import { useEditorStore } from './editor.store';
import { loadScene, product } from './recessTestKit';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(5, 4),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

describe('S7-02 withSpotStamp profileId swap & setFixtureLight validation', () => {
  it('preserves profileId when allowed by the new product across non-SPOT swaps (PENDANT -> CHANDELIER)', () => {
    const base = emptyScene('r');
    const prev = { itemId: 'i1', on: true, intensity: 1, profileId: 'pendant-diffuse' };
    const scene = { ...base, lighting: { ...base.lighting, fixtures: [prev] } };
    const res = withSpotStamp(scene, 'i1', { id: 'p-ch', fixtureType: 'CHANDELIER', categorySlug: 'avize-sarkit' }, prev);
    expect(res.dropped).toBe(false);
    expect(res.scene.lighting.fixtures?.[0]?.profileId).toBe('pendant-diffuse');
  });

  it('drops profileId with dropped=true when swapping to a lighting product that disallows it, and silently for NONE', () => {
    const base = emptyScene('r');
    const prev = { itemId: 'i1', on: true, intensity: 1, profileId: 'spot-24' };
    const scene = { ...base, lighting: { ...base.lighting, fixtures: [prev] } };

    const toPendant = withSpotStamp(scene, 'i1', { id: 'p-pen', fixtureType: 'PENDANT', categorySlug: 'avize-sarkit' }, prev);
    expect(toPendant.dropped).toBe(true);
    expect(toPendant.scene.lighting.fixtures?.[0]?.profileId).toBeUndefined();

    const toSofa = withSpotStamp(scene, 'i1', { id: 'p-sofa', fixtureType: 'NONE', categorySlug: 'kanepe' }, prev);
    expect(toSofa.dropped).toBe(false);
    expect(toSofa.scene.lighting.fixtures?.[0]?.profileId).toBeUndefined();
  });

  it('setFixtureLight ignores disallowed profileId and clears beam/optic/angle on profileId: null', () => {
    const pFloor = product('p-floor', { fixtureType: 'FLOOR_LAMP', anchorType: 'FLOOR', categorySlug: 'lambader' });
    const item = {
      id: 'i1',
      productId: 'p-floor',
      variantId: null,
      assetVersion: 1,
      position: { x: 1, y: 0, z: 1 },
      rotationY: 0,
      anchor: 'FLOOR' as const,
      origin: 'MANUAL' as const,
    };
    const base = emptyScene('r');
    loadScene(
      { ...base, items: [item], lighting: { ...base.lighting, fixtures: [{ itemId: 'i1', on: true, intensity: 1, beam: 60, optic: 'OPAL' }] } },
      [pFloor],
      room,
    );

    // Disallowed profileId is ignored
    useEditorStore.getState().setFixtureLight('i1', { profileId: 'spot-24' });
    expect(useEditorStore.getState().scene!.lighting.fixtures?.[0]?.profileId).toBeUndefined();

    // Allowed profileId is written and clears legacy beam/optic
    useEditorStore.getState().setFixtureLight('i1', { profileId: 'uplight-floor' });
    expect(useEditorStore.getState().scene!.lighting.fixtures?.[0]).toMatchObject({ profileId: 'uplight-floor' });
    expect(useEditorStore.getState().scene!.lighting.fixtures?.[0]?.beam).toBeUndefined();
    expect(useEditorStore.getState().scene!.lighting.fixtures?.[0]?.optic).toBeUndefined();

    // profileId: null resets to product default
    useEditorStore.getState().setFixtureLight('i1', { profileId: null });
    expect(useEditorStore.getState().scene!.lighting.fixtures?.[0]?.profileId).toBeUndefined();
  });
});
