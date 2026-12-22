// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { GLAZED_DOOR_MIN_FILL, openGlazedShare, resolveExterior, windowFillLights } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { loadScene, room, sceneOf } from '../recessTestKit';
import { getOpeningGlass, registerOpeningGlass } from './glazedOpenings';
import { slideProduct, type SlideKind } from './slidingTestKit';
import { windowFillFacts } from './windowFillFacts';

/**
 * CV2-16g1b-1b-render review, moved from `Lights.slide.test.tsx` by S1-03a: the live view no longer mounts window fills, but the render
 * hand-over still feeds `windowFillFacts` into `windowFillLights` (`renderWebFacts` → `renderDaylight`). The daylight of a sliding door
 * through that pipeline: opening never lowers it.
 */
const WIDTH = 1.8;
const doorRoom = (swing: string): RoomDocument => ({
  ...room,
  openings: [{ id: 'door', wallIndex: 0, type: 'DOOR', width: WIDTH, height: 2.1, sillHeight: 0, offset: 1, swing } as RoomDocument['openings'][number]],
});
const GLASS = { minX: -0.9, maxX: 0.9, minY: -0.84, maxY: 0.84 };
const SHUT_SHARE = (1.8 * 1.68) / (1.8 * 2.1);

let current: RoomDocument = room;
function setup(kind: SlideKind | 'hinged', swing: string, travel?: number) {
  const base = slideProduct(kind === 'hinged' ? 'IN_FRAME' : kind);
  const product = kind === 'hinged' ? { ...base, opening: { ...base.opening!, operation: 'SINGLE_LEAF' as const, slideMode: null } } : base;
  const scene = { ...sceneOf([]), lighting: { preset: 'DAYLIGHT' } as never, openings: [{ openingId: 'door', productId: product.id }] };
  loadScene(scene, [product]);
  useEditorStore.setState({ openDoors: {} });
  current = doorRoom(swing);
  return registerOpeningGlass('door', { bounds: GLASS, ...(travel === undefined ? {} : { slideTravel: travel }) }, useEditorStore.getState().designId);
}
const setOpen = (open: boolean) => useEditorStore.setState({ openDoors: open ? { door: true } : {} });
const fill = (): number => {
  const s = useEditorStore.getState();
  const facts = windowFillFacts(current, s.scene!, s.products, { glass: getOpeningGlass(), openDoors: s.openDoors, draftOpeningId: s.draftOpeningId });
  const fills = windowFillLights(current, s.scene!, resolveExterior(s.scene!.lighting), { max: 4, ...facts }).filter((f) => f.openingId === 'door');
  expect(fills).toHaveLength(1);
  return fills[0]!.intensity;
};

describe('window fill of a sliding door (windowFillFacts → windowFillLights, the render path)', () => {
  it('opening a sürme (IN_FRAME, moving pane travels W/2) never lowers the fill and lands on shut*(1-c)+c', () => {
    const off = setup('IN_FRAME', 'INWARD_LEFT', 0.9);
    const shut = fill();
    expect(shut).toBeGreaterThan(0);
    setOpen(true);
    const open = fill();
    expect(open).toBeGreaterThanOrEqual(shut);
    expect(open / shut).toBeCloseTo(openGlazedShare(SHUT_SHARE, 0.9, WIDTH) / SHUT_SHARE);
    expect(open / shut).toBeGreaterThan(1);
    setOpen(false);
    expect(fill()).toBeCloseTo(shut);
    off();
  });

  it.each([['SURFACE'], ['POCKET'], ['hinged']] as const)('%s: opening gives the full fill, never less than shut', (kind) => {
    const off = setup(kind, 'INWARD_LEFT');
    const shut = fill();
    setOpen(true);
    expect(fill()).toBeGreaterThanOrEqual(shut);
    expect(fill() / shut).toBeCloseTo(1 / Math.max(SHUT_SHARE, GLAZED_DOOR_MIN_FILL));
    off();
  });

  it('a stale open flag on a slide door with swing NONE changes nothing; a hinged door keeps the raw flag', () => {
    for (const [kind, travel] of [['IN_FRAME', 0.9], ['SURFACE', undefined], ['POCKET', undefined]] as const) {
      const off = setup(kind, 'NONE', travel);
      const shut = fill();
      setOpen(true);
      expect(fill(), kind).toBeCloseTo(shut);
      off();
    }
    const off = setup('hinged', 'NONE');
    const shut = fill();
    setOpen(true);
    expect(fill()).toBeGreaterThan(shut);
    off();
  });
});
