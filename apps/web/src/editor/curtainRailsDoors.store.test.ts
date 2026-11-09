/**
 * CV2-16g1b-3: the editor store offers curtain rails over an outer-wall door as over a window. A balcony door gets a rail and a curtain
 * binds to it; an interior-wall door and a plain opening get none; `fitOpeningScene` widens a door rail with its door.
 */
import { describe, expect, it } from 'vitest';
import { type RoomDocument } from '@keyif/scene-schema';
import { curtainOf, curtainProducts, emptySceneOf, roomWith } from './windowRailStoreScenario';
import { type EditorProduct } from './editor.api';
import { fitOpeningScene, useEditorStore } from './editor.store';

const door = { id: 'd', wallIndex: 0, type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: 'INWARD_LEFT' as const };
const reset = (room: RoomDocument) =>
  useEditorStore.setState({ scene: emptySceneOf(), room, products: curtainProducts(), past: [], future: [], dirty: false });
const store = () => useEditorStore.getState();

describe('addCurtainRail over an outer-wall door', () => {
  it('a balcony door gets a wall rail at ceiling - 0.05, 0.15 each side, and a curtain binds to it', () => {
    reset(roomWith([door]));
    expect(store().addCurtainRail('d')).toBe(true);
    const rail = store().scene!.curtainRails![0]!;
    expect(rail).toMatchObject({ wallIndex: 0, mount: 'WALL' });
    expect(rail.offset).toBeCloseTo(1.35);
    expect(rail.length).toBeCloseTo(1.2);
    expect(rail.height).toBeCloseTo(2.65);
    const r = store().addItem(curtainOf(1.4));
    if (!r.ok) throw new Error(r.reason);
    store().moveItem(r.value, { x: 3.9, y: 1, z: 0.05 }, 0);
    const item = store().scene!.items[0]!;
    // The 1.4 m curtain is wider than the 1.2 m rail: centred on it, top at the rod.
    expect(item.position.x).toBeCloseTo(1.95);
    expect(item.position.y + 2.5).toBeCloseTo(2.65);
    const codes = (store().validation?.issues ?? []).map((i) => i.code);
    expect(codes).not.toContain('CURTAIN_NOT_ON_WINDOW');
    expect(codes).not.toContain('CURTAIN_NOT_ON_RAIL');
    // one rail per door
    expect(store().addCurtainRail('d')).toBe(false);
  });

  it('a CEILING korniş over a door sits under the ceiling', () => {
    reset(roomWith([door]));
    expect(store().addCurtainRail('d', 'CEILING')).toBe(true);
    expect(store().scene!.curtainRails![0]).toMatchObject({ mount: 'CEILING' });
    expect(store().scene!.curtainRails![0]!.height).toBeCloseTo(2.66);
  });

  it('an interior-wall door and a plain opening get no rail', () => {
    const room: RoomDocument = {
      ...roomWith([{ ...door, id: 'hole', type: 'OPENING', swing: 'NONE' }]),
      structures: [{ id: 's', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 3, depth: 0.1, rotationY: 0 }],
      structureOpenings: [{ id: 'sd', structureId: 's', type: 'DOOR', width: 0.8, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' }],
    };
    reset(room);
    expect(store().addCurtainRail('sd')).toBe(false);
    expect(store().addCurtainRail('hole')).toBe(false);
    expect(store().scene!.curtainRails).toBeUndefined();
  });
});

describe('a SURFACE barn takes no curtain rail (CV2-16g1b-1a-i)', () => {
  const doorProductOf = (id: string, slideMode: 'SURFACE' | 'POCKET' | 'IN_FRAME' | null): EditorProduct => ({
    ...curtainOf(1),
    id,
    slug: id,
    categorySlug: 'kapi',
    width: 1,
    height: 2.2,
    opening: { productId: id, openingType: 'DOOR', operation: 'SLIDING', slideDepth: 0.1, stackHint: 'LEFT', clearWidth: 0.9, clearHeight: 2.1, slideMode },
  });
  const withProducts = (...ps: EditorProduct[]) => ({ ...curtainProducts(), ...Object.fromEntries(ps.map((p) => [p.id, p])) });
  const fit = (productId: string) => ({ ...emptySceneOf(), openings: [{ openingId: 'd', productId }] });

  it('refuses addCurtainRail over a door fitted with a SURFACE barn, and offers it for POCKET, IN_FRAME and an unmoded sliding door', () => {
    for (const [mode, ok] of [['SURFACE', false], ['POCKET', true], ['IN_FRAME', true], [null, true]] as const) {
      useEditorStore.setState({ scene: fit('slider'), room: roomWith([door]), products: withProducts(doorProductOf('slider', mode)), past: [], future: [], dirty: false });
      expect(store().addCurtainRail('d'), String(mode)).toBe(ok);
    }
    // A delisted barn is not drawn (the procedural leaf is), so it does not exclude a rail.
    useEditorStore.setState({ scene: fit('slider'), room: roomWith([door]), products: withProducts({ ...doorProductOf('slider', 'SURFACE'), available: false }), past: [], future: [], dirty: false });
    expect(store().addCurtainRail('d')).toBe(true);
  });

  it('fitOpeningScene leaves a rail untouched when the picked product is a SURFACE barn', () => {
    reset(roomWith([door]));
    store().addCurtainRail('d');
    const scene = store().scene!;
    const grown = roomWith([{ ...door, width: 1.4 }]);
    const products = withProducts(doorProductOf('barn', 'SURFACE'), doorProductOf('frame', 'IN_FRAME'));
    const barn = fitOpeningScene(scene, grown, 'd', { productId: 'barn' }, products, { oldSpan: { offset: 1.5, width: 0.9 } });
    expect(barn.curtainRails).toEqual(scene.curtainRails);
    const frame = fitOpeningScene(scene, grown, 'd', { productId: 'frame' }, products, { oldSpan: { offset: 1.5, width: 0.9 } });
    expect(frame.curtainRails![0]!.length).toBeCloseTo(1.7);
  });
});

describe('fitOpeningScene over a door', () => {
  it('widens the rail that covered the old door span to the resized door and keeps its height', () => {
    reset(roomWith([door]));
    store().addCurtainRail('d', 'WALL');
    store().setCurtainRailHeight(store().scene!.curtainRails![0]!.id, 2.4);
    const lowered = store().scene!;
    expect(lowered.curtainRails![0]!.height).toBeCloseTo(2.4);
    const grown = roomWith([{ ...door, width: 1.4 }]);
    const out = fitOpeningScene(lowered, grown, 'd', { productId: 'p' }, store().products, { oldSpan: { offset: 1.5, width: 0.9 } });
    const rail = out.curtainRails![0]!;
    expect(rail.offset).toBeCloseTo(1.35);
    expect(rail.length).toBeCloseTo(1.7);
    expect(rail.height).toBeCloseTo(2.4);
  });

  it('does not touch rails for a plain opening', () => {
    reset(roomWith([door]));
    store().addCurtainRail('d');
    const scene = store().scene!;
    const hole = roomWith([{ ...door, type: 'OPENING', swing: 'NONE' }]);
    const out = fitOpeningScene(scene, hole, 'd', { productId: 'p' }, store().products, { oldSpan: { offset: 1.5, width: 0.9 } });
    expect(out.curtainRails).toBe(scene.curtainRails);
  });
});

describe('a door beside a window on the same wall', () => {
  const window = { id: 'w', wallIndex: 0 as const, type: 'WINDOW' as const, width: 1.2, height: 1.2, sillHeight: 0.7, offset: 2.0, swing: 'NONE' as const };
  const near = { ...door, id: 'n', offset: 3.3 }; // window rail 1.85 .. 3.35 reaches into the door
  const far = { ...door, id: 'f', offset: 3.45 };
  const wide = (openings: RoomDocument['openings']) => ({ ...roomWith(openings), floorPolygon: [[0, 0], [6, 0], [6, 3], [0, 3]] as RoomDocument['floorPolygon'] });

  it('the window rail is not the door\'s: the door can have its own, trimmed short of it; the window rail is untouched', () => {
    reset(wide([window, near]));
    expect(store().addCurtainRail('w')).toBe(true);
    const windowRail = store().scene!.curtainRails![0]!;
    expect(store().addCurtainRail('n')).toBe(true);
    const [first, second] = store().scene!.curtainRails!;
    expect(first).toEqual(windowRail);
    expect(second!.offset).toBeCloseTo(windowRail.offset + windowRail.length);
    expect(second!.offset + second!.length).toBeCloseTo(4.35);
    // and the other order
    reset(wide([window, far]));
    expect(store().addCurtainRail('f')).toBe(true);
    expect(store().addCurtainRail('w')).toBe(true);
    expect(store().scene!.curtainRails).toHaveLength(2);
  });

  it('a door whose centre the window rail already covers cannot get a rail (refused, nothing changes)', () => {
    reset(wide([window, { ...door, id: 'c', offset: 2.9, width: 0.8 }]));
    expect(store().addCurtainRail('w')).toBe(true);
    const before = store().scene;
    // the door at 2.9 .. 3.7 overlaps the window (invalid in practice) - its centre 3.3 lies on the window's rail
    expect(store().addCurtainRail('c')).toBe(false);
    expect(store().scene).toBe(before);
  });
});
