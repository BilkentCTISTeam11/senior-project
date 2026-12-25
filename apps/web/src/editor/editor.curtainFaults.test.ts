/** GENEL-19: adding a curtain selects the curtain alone (B3), the curtain picked from a window's card hangs on that card's
 * rail for that catalogue visit only, and a window's rail is its own one. */
import { beforeEach, describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type CurtainRail, type RoomDocument } from '@keyif/scene-schema';
import { emptySceneOf } from './windowRailStoreScenario';
import { product } from './recessTestKit';
import { type EditorProduct } from './editor.api';
import { curtainsOnRail, useEditorStore } from './editor.store';
import { orphanRails, railOfOpening } from './curtainRailOwner';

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
  /** What the catalogue does with its pick: the add names the rail the catalogue was opened for, while that visit lasts. */
  const pick = () => {
    const railId = store().curtainRailTarget?.railId;
    return store().addItem(TUL, undefined, railId ? { curtainRailId: railId } : undefined);
  };
  const open = (n = 1) => store().openCurtainPicker(rails()[n]!.id, n ? 'w2' : 'w1');

  it('opens the catalogue at the curtains and hangs the curtain on that rail, one undo step', () => {
    open();
    expect([store().sheet, store().catalogBranch]).toEqual(['catalog', 'perde']);
    const steps = store().past.length;
    pick();
    expect(items()[0]!.wallIndex).toBe(2);
    expect(store().past).toHaveLength(steps + 1);
    store().undo();
    expect(items()).toHaveLength(0);
  });

  it('keeps the usual order for the next curtain of the same visit', () => {
    open();
    pick();
    pick();
    expect(items().map((i) => i.wallIndex)).toEqual([2, 0]);
  });

  it('a set takes the same rail', () => {
    open();
    const set = { ...TUL, id: 'set', isBundle: true, bundleMembers: [{ product: TUL, offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0 }] } as unknown as EditorProduct;
    expect(store().addBundle(set, undefined, { curtainRailId: store().curtainRailTarget!.railId }).ok).toBe(true);
    expect(items()[0]!.wallIndex).toBe(2);
  });

  it('an add that does not come from the catalogue (AI panel, waiting products, ?place=) keeps the usual order while the catalogue is open', () => {
    open();
    store().addItem(TUL);
    expect(items()[0]!.wallIndex).toBe(0);
    store().undo();
    open();
    store().requestPlacement(TUL);
    expect(items()[0]!.wallIndex).toBe(0);
  });

  const ends: [string, () => void][] = [
    ['the catalogue is closed', () => store().openSheet(null)],
    ['another sheet opens', () => store().openSheet('floor')],
    ['the AI panel opens', () => store().openSheet('ai')],
    ['the catalogue opens again', () => store().openCatalog()],
    ['another window is selected (the small sheet of a phone stays open)', () => store().selectShell({ kind: 'opening', id: 'w1' })],
    ['the korniş is undone', () => store().undo()],
    ['the rail is removed', () => store().removeCurtainRail(rails()[1]!.id)],
    ['a design is loaded', () => store().load({ designId: 'd', roomId: 'r', name: 'd', version: 1, room, scene: store().scene!, products: [TUL] })],
  ];
  for (const [when, act] of ends)
    it(`ends when ${when}, and does not come back`, () => {
      open();
      expect(store().curtainRailTarget).not.toBeNull();
      act();
      expect(store().curtainRailTarget).toBeNull();
      store().redo();
      expect(store().curtainRailTarget).toBeNull();
      pick();
      expect(items()[0]!.wallIndex).toBe(0);
    });

  it('stays while its own window is selected, and while something is added', () => {
    open();
    store().selectShell({ kind: 'opening', id: 'w2' });
    expect(store().curtainRailTarget).not.toBeNull();
    pick();
    expect(store().curtainRailTarget).not.toBeNull();
  });
});

/** The room of the review: w1 (0.5–1.5) and w2 (2.2–3.6) on wall 0, each with its korniş and w2 with a curtain. */
describe('the rail of a window (review 1)', () => {
  const at = (id: string, offset: number, width: number) => ({ ...windowOn(id, 0), offset, width });
  const cardRail = (opening: RoomDocument['openings'][number]) => railOfOpening(store().scene!, store().room!, store().products, opening)?.id;
  const inRoom = (openings: RoomDocument['openings']): RoomDocument => ({ ...room, openings });
  beforeEach(() => {
    useEditorStore.setState({ scene: emptySceneOf(), room: inRoom([at('w1', 0.5, 1), at('w2', 2.2, 1.4)]), past: [], future: [] });
    store().addCurtainRail('w1', 'CEILING');
    store().addCurtainRail('w2', 'CEILING');
  });

  it('is its own rail with its curtain, not a leftover it was moved over; only the empty leftover is listed', () => {
    const [gone, own] = rails() as [CurtainRail, CurtainRail];
    store().addItem(TUL, undefined, { curtainRailId: own.id });
    store().setRoom(inRoom([at('w2', 2.2, 1.4)]));
    expect(orphanRails(store().scene!, store().room!, store().products)).toMatchObject([{ rail: { id: gone.id }, overOpening: false }]);
    const start = store().scene!;
    // From 0.8 down the engine trims the window's own rail beside the leftover, so the leftover covers more of the window than its own rail does.
    for (const offset of [2, 1.8, 1.5, 1.2, 1, 0.8, 0.6, 0.5, 0.35, 0.2, 0]) {
      useEditorStore.setState({ scene: start, room: inRoom([at('w2', 2.2, 1.4)]) });
      const w2 = at('w2', offset, 1.4);
      store().setRoom(inRoom([w2]));
      // The curtain's rail is on the card and only the empty one is offered for removal in the list. Where the engine lets the two rails
      // overlap (0.35, 0.2), the curtain counts as the first one's (`railAt`), for the card as for every action on the rail.
      const hanging = (railId: string) => curtainsOnRail(store().scene!, store().room!, store().products, railId).length;
      expect(hanging(cardRail(w2)!), `offset ${offset}`).toBe(1);
      if (offset > 0.35) expect(cardRail(w2), `offset ${offset}`).toBe(own.id);
      const listed = orphanRails(store().scene!, store().room!, store().products);
      expect(listed.map((o) => hanging(o.rail.id)), `offset ${offset}`).toEqual([0]);
    }
    // Now the leftover (0.35–1.65) is partly over the living window: it must not say that there is none.
    expect(orphanRails(store().scene!, store().room!, store().products)[0]!.overOpening).toBe(true);
  });

  it('prefers a rail that belongs to the window over a neighbour\'s long rail that also covers it', () => {
    const openings = [at('w1', 0.5, 1.6), at('w2', 2.4, 1)];
    const long: CurtainRail = { id: 'long', wallIndex: 0, offset: 0.3, length: 3.2, height: 2.66, mount: 'CEILING' };
    const own: CurtainRail = { id: 'own', wallIndex: 0, offset: 2.6, length: 0.6, height: 2.66, mount: 'CEILING' };
    const show = (curtainRails: CurtainRail[]) => useEditorStore.setState({ room: inRoom(openings), scene: { ...emptySceneOf(), curtainRails } });
    show([long, own]);
    expect(openings.map((o) => cardRail(o))).toEqual(['long', 'own']);
    show([long]);
    expect(openings.map((o) => cardRail(o))).toEqual(['long', 'long']);
  });

  it('a leftover curtain that hangs beside the window does not take the card from the window\'s own empty rail', () => {
    const w2 = at('w2', 1.5, 1.4);
    const gone: CurtainRail = { id: 'gone', wallIndex: 0, offset: 0.35, length: 1.3, height: 2.66, mount: 'CEILING' };
    const own: CurtainRail = { id: 'own', wallIndex: 0, offset: 1.65, length: 1.4, height: 2.66, mount: 'CEILING' };
    useEditorStore.setState({ room: inRoom([w2]), scene: { ...emptySceneOf(), curtainRails: [gone, own] } });
    store().addItem(TUL, { x: 1, z: 0 });
    expect(items()[0]!.position.x).toBeLessThan(1.5);
    expect(cardRail(w2)).toBe('own');
  });
});
