// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderDaylight, resolveExterior, windowFillLights } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { guestItem, loadScene, product, room as baseRoom, sceneOf } from '../recessTestKit';
import { getOpeningGlass, registerOpeningGlass } from '../three/glazedOpenings';
import { useSkylightStatus } from '../three/skylight/skylightStatus';
import { slideProduct } from '../three/slidingTestKit';
import { windowFillFacts } from '../three/windowFillFacts';
import { currentRenderWebFacts, renderWebFacts } from './renderWebFacts';

/**
 * LV-8i-1b part 4, rewritten by S1-03a: the live view no longer mounts window fills, so `renderWebFacts` is checked against
 * `windowFillFacts` itself (the one place that gathers the web-only daylight facts): a glazed sliding door, an open door, a curtain, a
 * window; map for map.
 */
const room: RoomDocument = {
  ...baseRoom,
  openings: [
    { id: 'door', wallIndex: 0, type: 'DOOR', width: 1.8, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' },
    { id: 'win', wallIndex: 1, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.5, swing: 'NONE' },
  ] as RoomDocument['openings'],
};
const GLASS = { minX: -0.9, maxX: 0.9, minY: -0.84, maxY: 0.84 };

describe('renderWebFacts parity with windowFillFacts', () => {
  it('passes the facts windowFillFacts gathers (glazed + open slide door, curtain, window), and its daylight openings are the fills those facts light', () => {
    const door = slideProduct('IN_FRAME');
    const curtain = product('perde1', { anchorType: 'WALL', categorySlug: 'perde', width: 1.4, depth: 0.1, height: 2.2 });
    const items = [guestItem('curtain-1', 'perde1', 'none', { x: 3, y: 0, z: 0.1 }, { anchor: 'WALL', wallIndex: 1, parentItemId: undefined })];
    const scene = { ...sceneOf(items), lighting: { preset: 'DAYLIGHT' } as never, openings: [{ openingId: 'door', productId: door.id }] };
    loadScene(scene, [door, curtain], room);
    useEditorStore.setState({ openDoors: { door: true } });
    const off = registerOpeningGlass('door', { bounds: GLASS, slideTravel: 0.9 }, useEditorStore.getState().designId);
    const before = useEditorStore.getState();
    const live = windowFillFacts(room, before.scene!, before.products, { glass: getOpeningGlass(), openDoors: before.openDoors, draftOpeningId: before.draftOpeningId });

    const state = useEditorStore.getState();
    const facts = renderWebFacts({
      room,
      scene: state.scene!,
      products: state.products,
      glass: getOpeningGlass(),
      openDoors: state.openDoors,
      draftOpeningId: state.draftOpeningId,
      ceilingExposure: state.ceilingExposure,
      skylightCutFailed: useSkylightStatus.getState().cutFailed,
    });
    expect(facts.glazedOpenings!.size).toBeGreaterThan(0);
    expect(facts.openDoors).toEqual({ door: true });
    expect(facts.curtains!.has('curtain-1')).toBe(true);
    expect(facts.glazedOpenings).toEqual(live.glazedOpenings);
    expect(facts.openGlazedOpenings).toEqual(live.openGlazedOpenings);
    expect(facts.openDoors).toEqual(live.openDoors);
    expect(facts.curtains).toEqual(live.curtains);
    expect(facts.curtainRoles).toEqual(live.curtainRoles);
    expect(facts.fittedOpeningIds).toEqual(live.fittedOpeningIds);
    // The convenience reader is the same function over the live store.
    const current = currentRenderWebFacts(room, state.scene!, state.products);
    expect(current.glazedOpenings).toEqual(facts.glazedOpenings);
    expect(current.ceilingExposure).toBe(state.ceilingExposure);

    // The inventory's daylight openings are exactly the openings the live fills light, with the same factors.
    const exterior = resolveExterior(state.scene!.lighting);
    const liveFills = windowFillLights(room, state.scene!, exterior, { ...live, max: 4, gain: 1 });
    const daylight = renderDaylight({ room, scene: state.scene!, webFacts: facts });
    expect(daylight.openings.map((o) => o.id).sort()).toEqual(liveFills.map((f) => f.openingId).sort());
    off();
  });

  it('the skylight gates are the store/status values: covered ceiling and a failed cut pass through', () => {
    loadScene({ ...sceneOf([]), lighting: { preset: 'DAYLIGHT' } as never }, [], room);
    useEditorStore.setState({ ceilingExposure: 'COVERED' });
    useSkylightStatus.setState({ cutFailed: true });
    const facts = currentRenderWebFacts(room, useEditorStore.getState().scene!, {});
    expect(facts.ceilingExposure).toBe('COVERED');
    expect(facts.skylightCutFailed).toBe(true);
    useSkylightStatus.setState({ cutFailed: false });
    useEditorStore.setState({ ceilingExposure: null });
  });
});
