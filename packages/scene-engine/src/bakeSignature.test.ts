import { describe, expect, it } from 'vitest';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { BAKE_SIGNATURE_VERSION, canonicalBakePayload } from './bakeSignature';

function baseRoom(): RoomDocument {
  return {
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    ceilingHeight: 2.7,
    openings: [
      { id: 'win-1', wallIndex: 0, type: 'WINDOW', width: 1.5, height: 1.4, sillHeight: 0.9, offset: 1.2 },
    ],
    capturedObjects: [],
    raisedAreas: [],
    ceilingAreas: [],
    floorPolygon: [
      [0, 0],
      [5, 0],
      [5, 4],
      [0, 4],
    ],
  };
}

function baseScene(): SceneDocument {
  return {
    schemaVersion: 1,
    roomId: 'room-1',
    floor: { key: 'oak-warm' },
    defaultWall: { key: 'white-warm' },
    walls: [],
    openings: [],
    lighting: {
      preset: 'DAYLIGHT',
      fixtureItemId: null,
      exterior: { azimuth: 140, elevation: 45, intensity: 1, colorTemp: 6500, mode: 'SUN' },
      defaultSpotsOn: true,
      builtInLedOn: true,
      fixtures: [
        { itemId: 'lamp-1', on: true, intensity: 1, colorTemp: 3000, profileId: 'downlight-narrow' },
        { itemId: 'lamp-2', on: false, intensity: 0.8 },
      ],
    },
    items: [
      {
        id: 'lamp-1',
        productId: 'p-lamp',
        variantId: null,
        assetVersion: 1,
        anchor: 'CEILING',
        origin: 'MANUAL',
        position: { x: 2.5, y: 2.6, z: 2.0 },
        rotationY: 0,
      },
      {
        id: 'sofa-1',
        productId: 'p-sofa',
        variantId: null,
        assetVersion: 1,
        anchor: 'FLOOR',
        origin: 'MANUAL',
        position: { x: 1.0, y: 0, z: 1.5 },
        rotationY: 0,
      },
    ],
  };
}

describe('S7-04 canonicalBakePayload', () => {
  it('is deterministic across collection ordering and 4-decimal float quantization / -0', () => {
    const r = baseRoom();
    const s1 = baseScene();
    const s2 = baseScene();
    // Reverse item and fixture arrays + introduce -0 and sub-0.00001 noise
    s2.items = [...s2.items].reverse();
    s2.items[0]!.position = { x: 1.00001, y: -0, z: 1.49999 };
    s2.lighting.fixtures = [...(s2.lighting.fixtures ?? [])].reverse();

    const p1 = canonicalBakePayload(r, s1);
    const p2 = canonicalBakePayload(r, s2);
    expect(p1).toBe(p2);
    expect(p1).toContain(`"v":${BAKE_SIGNATURE_VERSION}`);
  });

  it('ignores an overridden preset, cameras, electrical points, fixtureItemId and items[].origin', () => {
    const r = baseRoom();
    const s1 = baseScene();
    const s2 = baseScene();
    s2.lighting.preset = 'WARM_EVENING';
    s2.lighting.fixtureItemId = 'lamp-1';
    s2.items[0]!.origin = 'AI';
    s2.cameras = [
      { id: 'cam-1', name: 'View 1', position: [1, 1.5, 1], target: [2, 1.5, 2], fov: 60 },
    ] as unknown as SceneDocument['cameras'];
    s2.electrical = { points: [{ id: 'p', kind: 'WALL_LIGHT', on: { wallId: 'w' }, along: 1, height: 1.9 }], controls: [{ id: 'c', switches: ['p'], lights: ['item:lamp-1'] }] };

    expect(canonicalBakePayload(r, s1)).toBe(canonicalBakePayload(r, s2));
  });

  it('distinguishes the saved mode and legacy presets when they alter the baked pair', () => {
    const s = baseScene();
    const before = canonicalBakePayload(baseRoom(), s);
    s.lighting.exterior = { ...s.lighting.exterior!, mode: 'MOON' };
    expect(canonicalBakePayload(baseRoom(), s)).not.toBe(before);
    delete s.lighting.exterior;
    const legacy = canonicalBakePayload(baseRoom(), s);
    s.lighting.preset = 'WARM_EVENING';
    expect(canonicalBakePayload(baseRoom(), s)).not.toBe(legacy);
  });

  it('invalidates on every lighting-affecting room and scene change', () => {
    const base = canonicalBakePayload(baseRoom(), baseScene());

    // 1. Item move
    const moved = baseScene();
    moved.items[1]!.position = { x: 1.25, y: 0, z: 1.5 };
    expect(canonicalBakePayload(baseRoom(), moved)).not.toBe(base);

    // 2. Material change
    const floorChanged = baseScene();
    floorChanged.floor = { key: 'walnut-dark' };
    expect(canonicalBakePayload(baseRoom(), floorChanged)).not.toBe(base);

    // 3. Fixture profile / optic / beam / recess / angle change
    const profileChanged = baseScene();
    profileChanged.lighting.fixtures![0]!.profileId = 'downlight-wide';
    expect(canonicalBakePayload(baseRoom(), profileChanged)).not.toBe(base);

    const beamChanged = baseScene();
    beamChanged.lighting.fixtures![0]!.beam = 'WIDE';
    expect(canonicalBakePayload(baseRoom(), beamChanged)).not.toBe(base);

    // 4. capturedLightsOn toggle
    const capOff = baseScene();
    capOff.lighting.capturedLightsOn = false;
    expect(canonicalBakePayload(baseRoom(), capOff)).not.toBe(base);

    // 5. Curtain rail open state
    const curtainChanged = baseScene();
    curtainChanged.curtainRails = [
      { id: 'cr-1', openingId: 'win-1', layers: [{ open: 0.5 }] },
    ] as unknown as SceneDocument['curtainRails'];
    expect(canonicalBakePayload(baseRoom(), curtainChanged)).not.toBe(base);

    // 6. Room geometry (ceilingFrame / wall thickness / capturedObjects)
    const ceilingFrameRoom = baseRoom();
    ceilingFrameRoom.ceilingFrame = { width: 0.4, elevation: 2.5 } as unknown as RoomDocument['ceilingFrame'];
    expect(canonicalBakePayload(ceilingFrameRoom, baseScene())).not.toBe(base);

    const thickWallRoom = baseRoom();
    thickWallRoom.walls = [{ id: 'w0', thickness: 0.25 }] as unknown as RoomDocument['walls'];
    expect(canonicalBakePayload(thickWallRoom, baseScene())).not.toBe(base);

    // 7. Additional schema fields (structureOpenings, capturedObjects, kitchenRuns, compositions, items[].config, fixtures[].optic/recess/angle)
    const structOpenRoom = baseRoom();
    structOpenRoom.structureOpenings = [{ id: 'so-1', structureId: 'st-1', type: 'DOOR', width: 0.9, height: 2.1 }] as unknown as RoomDocument['structureOpenings'];
    expect(canonicalBakePayload(structOpenRoom, baseScene())).not.toBe(base);

    const capObjRoom = baseRoom();
    capObjRoom.capturedObjects = [{ id: 'co-1', category: 'LAMP', width: 0.4, depth: 0.4, height: 1.5 }] as unknown as RoomDocument['capturedObjects'];
    expect(canonicalBakePayload(capObjRoom, baseScene())).not.toBe(base);

    const kitchenScene = baseScene();
    kitchenScene.kitchenRuns = [{ id: 'kr-1', wallIndex: 0 }] as unknown as SceneDocument['kitchenRuns'];
    expect(canonicalBakePayload(baseRoom(), kitchenScene)).not.toBe(base);

    const compScene = baseScene();
    compScene.compositions = [{ id: 'cmp-1', systemSlug: 'pax' }] as unknown as SceneDocument['compositions'];
    expect(canonicalBakePayload(baseRoom(), compScene)).not.toBe(base);

    const cfgScene = baseScene();
    cfgScene.items[1]!.config = { width: 2.2 } as unknown as SceneDocument['items'][number]['config'];
    expect(canonicalBakePayload(baseRoom(), cfgScene)).not.toBe(base);

    const opticScene = baseScene();
    opticScene.lighting.fixtures![0]!.optic = 'DIFFUSED';
    expect(canonicalBakePayload(baseRoom(), opticScene)).not.toBe(base);
  });

  it('sorts capturedEdits by capturedId, SceneDocument.walls by wallIndex, preserves RoomDocument.walls edge order, and uses code-unit sort', () => {
    const s1 = baseScene();
    const s2 = baseScene();
    s1.capturedEdits = [
      { capturedId: 'c-1', hidden: true },
      { capturedId: 'c-2', hidden: false },
    ] as unknown as SceneDocument['capturedEdits'];
    s2.capturedEdits = [...s1.capturedEdits!].reverse();
    s1.walls = [
      { wallIndex: 0, material: { key: 'a' } },
      { wallIndex: 2, material: { key: 'b' } },
    ] as unknown as SceneDocument['walls'];
    s2.walls = [...s1.walls].reverse();
    expect(canonicalBakePayload(baseRoom(), s1)).toBe(canonicalBakePayload(baseRoom(), s2));

    // RoomDocument.walls is positionally ordered (swapping edge 0 & edge 1 MUST change signature)
    const r1 = baseRoom();
    const r2 = baseRoom();
    r1.walls = [{ id: 'w-a', thickness: 0.15 }, { id: 'w-b', thickness: 0.3 }] as unknown as RoomDocument['walls'];
    r2.walls = [{ id: 'w-b', thickness: 0.3 }, { id: 'w-a', thickness: 0.15 }] as unknown as RoomDocument['walls'];
    expect(canonicalBakePayload(r1, baseScene())).not.toBe(canonicalBakePayload(r2, baseScene()));

    // Locale-independent UTF-16 code-unit order: uppercase 'I' (0x49) precedes lowercase 'i' (0x69)
    const sIds = baseScene();
    sIds.lighting.defaultSpotIds = ['item-i', 'item-I'];
    const payload = canonicalBakePayload(baseRoom(), sIds);
    expect(payload.indexOf('"item-I"')).toBeLessThan(payload.indexOf('"item-i"'));
  });
});
