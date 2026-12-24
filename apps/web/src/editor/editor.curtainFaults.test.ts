/** GENEL-19: adding a curtain selects the curtain alone (B3), and the curtain picked from a window's card hangs on that card's rail. */
import { beforeEach, describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type CurtainRail, type RoomDocument } from '@keyif/scene-schema';
import { emptySceneOf } from './windowRailStoreScenario';
import { product } from './recessTestKit';
import { useEditorStore } from './editor.store';

const windowOn = (id: string, wallIndex: number) => ({ id, wallIndex, type: 'WINDOW' as const, width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' as const });
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(5, 4), ceilingHeight: 2.7,
  openings: [windowOn('w1', 0), windowOn('w2', 2)], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const TUL = product('tul', { anchorType: 'WALL', categorySlug: 'perde', name: 'Tül', width: 1.4, depth: 0.1, height: 2.2 });
const store = () => useEditorStore.getState();
const items = () => store().scene!.items;
const rails = () => store().scene!.curtainRails as CurtainRail[];

beforeEach(() => {
  useEditorStore.setState({
    scene: emptySceneOf(), room, products: { tul: TUL }, past: [], future: [], dirty: false, readOnly: false, curtainLayersEnabled: false,
    selectedId: null, selectedCapturedId: null, selectedShell: null, placementNotice: null, sheet: null, curtainRailTarget: null,
  });
  store().addCurtainRail('w1', 'CEILING');
  store().addCurtainRail('w2', 'CEILING');
  expect(rails()).toHaveLength(2);
});

describe('adding a curtain selects only the curtain', () => {
  it('lets go of the window that was selected while its korniş was added', () => {
    useEditorStore.setState({ selectedShell: { kind: 'opening', id: 'w1' } });
    const added = store().addItem(TUL);
    expect(added.ok).toBe(true);
    expect(store().selectedId).toBe(items()[0]!.id);
    expect(store().selectedShell).toBeNull();
  });

  it('does the same for a curtain added to a layer', () => {
    useEditorStore.setState({ curtainLayersEnabled: true });
    expect(store().setCurtainRailLayerCount(rails()[0]!.id, 2).ok).toBe(true);
    useEditorStore.setState({ selectedShell: { kind: 'opening', id: 'w1' } });
    expect(store().addCurtainToLayer(rails()[0]!.id, 1, TUL).ok).toBe(true);
    expect(store().selectedId).toBe(items()[0]!.id);
    expect(store().selectedShell).toBeNull();
  });
});

describe('the curtain picked from a card', () => {
  it('opens the catalogue at the curtains and hangs the curtain on that rail, one undo step', () => {
    const target = rails()[1]!;
    store().openCurtainPicker(target.id);
    expect([store().sheet, store().catalogBranch]).toEqual(['catalog', 'perde']);
    const steps = store().past.length;
    store().addItem(TUL);
    expect(items()[0]!.wallIndex).toBe(target.wallIndex);
    expect(store().past).toHaveLength(steps + 1);
    store().undo();
    expect(items()).toHaveLength(0);
  });

  it('keeps the usual order for the next curtain, and for a catalogue opened any other way', () => {
    store().openCurtainPicker(rails()[1]!.id);
    store().addItem(TUL);
    store().addItem(TUL);
    expect(items().map((i) => i.wallIndex)).toEqual([2, 0]);
    store().undo();
    store().undo();
    store().openCurtainPicker(rails()[1]!.id);
    store().openCatalog();
    store().addItem(TUL);
    expect(items()[0]!.wallIndex).toBe(0);
  });

  it('falls back to the usual order when the rail is gone', () => {
    const target = rails()[1]!.id;
    store().openCurtainPicker(target);
    store().removeCurtainRail(target);
    store().addItem(TUL);
    expect(items()[0]!.wallIndex).toBe(0);
  });
});
