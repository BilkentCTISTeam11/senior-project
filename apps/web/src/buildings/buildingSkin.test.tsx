// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { syntheticBuildingRooms, type BuildingFacadeBody } from '@keyif/scene-engine';
import type { BuildingExterior } from '@keyif/scene-schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setEntrance, setRoofType } from './buildingExteriorDraft';
import { tryBuildExteriorModel, useBuildingExteriorModel, type BuildingExteriorModel } from './buildingExteriorModel';
import { useBuildingSkin, useBuildingSurroundings, type BuildingSkinState } from './buildingSkin';
import type { SurroundingsView } from '../rooms/homeSurroundings';

/**
 * P3-8e S5: the building skin and surroundings hooks over a synthetic building (`syntheticBuildingRooms`, the engine's room-level generator): the skin is
 * at most six merged meshes for the WHOLE building, the road exists only once the entrance is marked, a roof edit never rebuilds the envelope, and a
 * failure or a disabled flag leaves no skin.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const block = (): BuildingFacadeBody => syntheticBuildingRooms({ levels: 3, unitsPerLevel: 2, roomsPerUnit: 2, seed: 1 });

interface Probe { skin: BuildingSkinState; surroundings: SurroundingsView | null; model: BuildingExteriorModel | null }
let root: ReturnType<typeof createRoot> | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; });

function mount(initial: { facade: BuildingFacadeBody | undefined; exterior: BuildingExterior | null; enabled?: boolean; loading?: boolean }) {
  const out: { current: Probe } = { current: undefined as unknown as Probe };
  function View({ facade, exterior, enabled, loading }: typeof initial) {
    const model = useBuildingExteriorModel(facade, exterior, enabled ?? true);
    const skin = useBuildingSkin(model, { enabled: enabled ?? true, loading: loading ?? false, lowDetail: true });
    const surroundings = useBuildingSurroundings(model, { enabled: skin.status === 'on', buildingId: 'b1', plot: exterior?.plot ?? null, northAngle: null, lowDetail: true });
    out.current = { skin, surroundings, model };
    return null;
  }
  const host = document.createElement('div');
  root = createRoot(host);
  const render = (props: typeof initial) => act(() => root!.render(<View {...props} />));
  render(initial);
  return { out, render };
}

describe('the building model, skin and surroundings', () => {
  it('builds meshes for a synthetic building: at most six material groups over all levels', () => {
    const { out } = mount({ facade: block(), exterior: null });
    expect(out.current.model).not.toBeNull();
    expect(out.current.skin.status).toBe('on');
    const parts = out.current.skin.skin!.parts;
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.length).toBeLessThanOrEqual(6);
    expect(new Set(parts.map((p) => p.group)).size).toBe(parts.length); // one mesh per group, not per level
    expect(out.current.skin.skin!.triangles).toBeGreaterThan(0);
    expect(out.current.model!.roofs.length).toBeGreaterThan(0);
  });

  it('has no entrance and no road until the entrance is marked; marking it adds the road', () => {
    const facade = block();
    const { out, render } = mount({ facade, exterior: null });
    expect(out.current.surroundings).not.toBeNull();
    expect(out.current.model!.entrance).toBeNull();
    expect(out.current.surroundings!.layout.path).toBeNull();
    // A point on the south face of the lowest level: the engine snaps it to the facade within 3 m.
    const env = out.current.model!.result.envelope!;
    const seg = env.segments.find((s) => s.levelId === env.levels[0]!.levelId)!;
    const mid = { x: (seg.a[0] + seg.b[0]) / 2, z: (seg.a[1] + seg.b[1]) / 2 };
    render({ facade, exterior: setEntrance(null, mid) });
    expect(out.current.model!.entrance).not.toBeNull();
    expect(out.current.surroundings!.layout.path).not.toBeNull();
    // A point far from every facade is ignored (stale), no road.
    render({ facade, exterior: setEntrance(null, { x: 500, z: 500 }) });
    expect(out.current.model!.entranceStale).toBe(true);
    expect(out.current.surroundings!.layout.path).toBeNull();
  });

  it('a roof edit rebuilds the roofs and the skin but not the envelope; marking the entrance rebuilds neither', () => {
    const facade = block();
    const { out, render } = mount({ facade, exterior: null });
    const first = out.current.model!;
    render({ facade, exterior: setRoofType(null, 'FLAT') });
    expect(out.current.model!.result).toBe(first.result); // the same envelope object
    expect(out.current.model!.roofs).not.toBe(first.roofs);
    const second = out.current.model!;
    render({ facade, exterior: setEntrance(setRoofType(null, 'FLAT'), { x: 1, z: 1 }) });
    expect(out.current.model!.result).toBe(second.result);
    expect(out.current.model!.roofs).toBe(second.roofs);
  });

  it('the bulk answer turns the asked doors into balcony guards but still lists them for the card', () => {
    const facade = block();
    const ask = tryBuildExteriorModel(facade, null)!;
    expect(ask.askedDoors.length).toBeGreaterThan(0);
    const bulk = tryBuildExteriorModel(facade, { v: 1, doorsDefault: 'BALCONY' })!;
    expect(bulk.result.undecidedDoors).toHaveLength(0);
    expect(bulk.askedDoors.map((d) => d.openingId).sort()).toEqual(ask.askedDoors.map((d) => d.openingId).sort());
  });

  it('disabled: nothing is built; loading and a failed build leave no skin', () => {
    const off = mount({ facade: block(), exterior: null, enabled: false });
    expect(off.out.current.model).toBeNull();
    expect(off.out.current.skin).toEqual({ skin: null, status: 'off' });
    act(() => root?.unmount());
    const loading = mount({ facade: undefined, exterior: null, loading: true });
    expect(loading.out.current.skin).toEqual({ skin: null, status: 'loading' });
    act(() => root?.unmount());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const empty = mount({ facade: { levels: [], units: [] }, exterior: null });
    expect(empty.out.current.skin.status).toBe('fallback');
    expect(empty.out.current.skin.skin).toBeNull();
    warn.mockRestore();
  });
});
