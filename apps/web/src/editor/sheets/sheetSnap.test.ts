// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RoomDocument } from '@keyif/scene-schema';
import { type Sheet, useEditorStore } from '../editor.store';
import { surfaceRoom, surfaceScene } from '../surfaceProducts.fixtures';
import {
  defaultSnap,
  lightingVisibleWindow,
  nextSheetSnap,
  releaseVelocity,
  resolveSnap,
  type SheetSnap,
  snapHeights,
  halfRatioOf,
  fullRatioOf,
} from './sheetSnap';

describe('the scan review sheet keeps the plan visible (M9 phone review)', () => {
  it('its collapsed stop is 33 % and its tall stop 70 % of the editor, every other panel keeps its own stops', () => {
    expect(halfRatioOf('match')).toBe(0.33);
    expect(fullRatioOf('match')).toBe(0.7);
    expect(halfRatioOf('catalog')).toBe(0.5);
    expect(halfRatioOf(null)).toBe(0.5);
    expect(fullRatioOf('catalog')).toBeUndefined();
    expect(snapHeights(844, halfRatioOf('match'), fullRatioOf('match'))).toEqual({ small: 104, half: 279, full: 591 });
    expect(snapHeights(800, halfRatioOf('match'), fullRatioOf('match')).full).toBe(560);
    expect(snapHeights(844)).toEqual({ small: 104, half: 422, full: 772 });
  });
  it('the camera window leaves at least 60 % of the view above the collapsed sheet and 30 % above the tall one', () => {
    const at = (snap: SheetSnap) => lightingVisibleWindow(390, 844, snap, halfRatioOf('match'), fullRatioOf('match')).bottom;
    expect(at('half')).toBeGreaterThanOrEqual(0.66);
    expect(at('full')).toBeGreaterThanOrEqual(0.29);
    expect(at('full')).toBeLessThan(at('half'));
  });
});

describe('snapHeights', () => {
  it('derives half and full from the editor height and keeps small fixed', () => {
    expect(snapHeights(915)).toEqual({ small: 104, half: 458, full: 843 });
    expect(snapHeights(667)).toEqual({ small: 104, half: 334, full: 595 });
  });
});

describe('resolveSnap', () => {
  const vh = 915; // small 104, half 458, full 843
  it('settles on the nearest stop when released still', () => {
    expect(resolveSnap(150, 0, vh)).toBe('small');
    expect(resolveSnap(400, 0, vh)).toBe('half');
    expect(resolveSnap(700, 0, vh)).toBe('full');
  });
  it('lets a fling carry past the nearest stop', () => {
    // 440 px is next to half; a fast upward fling (negative = moving up) lands on full, a downward one on small.
    expect(resolveSnap(440, -2.5, vh)).toBe('full');
    expect(resolveSnap(440, 2.5, vh)).toBe('small');
  });
  it('clamps at both ends (Q6: a fling down from small stays small)', () => {
    expect(resolveSnap(104, 5, vh)).toBe('small');
    expect(resolveSnap(843, -5, vh)).toBe('full');
  });
  it('uses the capped heights it is given; equal half/full resolve to the lower stop', () => {
    const heights = { small: 104, half: 300, full: 300 };
    expect(resolveSnap(290, 0, vh, heights)).toBe('half');
    expect(resolveSnap(120, 0, vh, heights)).toBe('small');
  });
});

describe('releaseVelocity', () => {
  it('measures the last 100 ms, the release point included', () => {
    const samples = [
      { y: 500, t: 0 },
      { y: 450, t: 50 },
      { y: 400, t: 100 },
      { y: 300, t: 150 },
    ];
    expect(releaseVelocity(samples, 150)).toBeCloseTo(-1.5); // 450 → 300 px over the last 100 ms (t 50–150)
  });
  it('does not fling after a pause before the finger lifts', () => {
    // Fast move, then the finger rests 300 ms; the release sample is the only one in the window.
    const samples = [
      { y: 500, t: 0 },
      { y: 300, t: 60 },
      { y: 300, t: 360 },
    ];
    expect(releaseVelocity(samples, 360)).toBe(0);
    expect(resolveSnap(440, releaseVelocity(samples, 360), 915)).toBe('half');
  });
  it('is 0 for a single sample or no elapsed time', () => {
    expect(releaseVelocity([{ y: 1, t: 5 }], 5)).toBe(0);
    expect(releaseVelocity([{ y: 1, t: 5 }, { y: 9, t: 5 }], 5)).toBe(0);
  });
});

describe('defaultSnap', () => {
  it('opens the catalogue and cost full, every other panel half', () => {
    expect(defaultSnap('catalog')).toBe('full');
    expect(defaultSnap('cost')).toBe('full');
    for (const sheet of ['lighting', 'floor', 'wall', 'openings', 'structures', 'room', 'variant'] as Sheet[])
      expect(defaultSnap(sheet)).toBe('half');
  });
});

describe('nextSheetSnap', () => {
  it.each<[Sheet, SheetSnap, Sheet, boolean, SheetSnap]>([
    [null, 'small', 'floor', false, 'half'], // a panel opens at its default
    ['floor', 'full', 'wall', false, 'half'], // a different panel: its default
    ['wall', 'small', 'catalog', true, 'full'],
    ['wall', 'full', 'wall', false, 'full'], // the same panel again keeps a half/full sheet
    ['wall', 'half', 'wall', false, 'half'],
    ['wall', 'small', 'wall', false, 'half'], // …but lifts a collapsed one
    ['catalog', 'half', 'catalog', true, 'full'], // a new catalogue session starts at the default
    ['floor', 'full', null, false, 'full'], // closing leaves the value alone
  ])('%s/%s → %s (new session %s) = %s', (prevSheet, prevSnap, next, newSession, expected) => {
    expect(nextSheetSnap({ prevSheet, prevSnap, nextSheet: next, newSession })).toBe(expected);
  });
});

describe('lightingVisibleWindow', () => {
  it('keeps the desktop window as before', () => {
    expect(lightingVisibleWindow(1280, 800, 'half')).toEqual({
      left: 0,
      right: (1280 - 528) / 1280,
      top: 90 / 800,
      bottom: 1,
    });
    expect(lightingVisibleWindow(800, 600, null).right).toBeCloseTo(0.34);
  });
  it('keeps the old phone window when no snap is known', () => {
    expect(lightingVisibleWindow(412, 915, null)).toEqual({ left: 0, right: 1, top: 90 / 915, bottom: 0.22 });
  });
  it('frames everything above the phone sheet at its snap (and above the lifted bottom row at small)', () => {
    expect(lightingVisibleWindow(412, 915, 'half').bottom).toBeCloseTo((915 - 458) / 915);
    expect(lightingVisibleWindow(412, 915, 'small').bottom).toBeCloseTo((915 - 104 - 60) / 915);
    // Full leaves less than the top bar + 10 %: the window never collapses.
    expect(lightingVisibleWindow(412, 915, 'full').bottom).toBeCloseTo(90 / 915 + 0.1);
  });
});

describe('store: every action that writes `sheet` sets the snap through nextSheetSnap (S1)', () => {
  const room: RoomDocument = {
    ...surfaceRoom,
    capturedObjects: [
      {
        id: 'scan',
        category: 'appliances.refrigerator',
        anchor: 'FLOOR',
        width: 0.6,
        depth: 0.7,
        height: 1.8,
        position: { x: 1.5, y: 0, z: 1.5 },
        rotationY: 0,
        visible: true,
        userCorrected: false,
        colorHex: '#eeeeee',
      },
    ],
  };
  const reset = (sheet: Sheet = null, sheetSnap: SheetSnap = 'half') => {
    useEditorStore.getState().load({
      designId: 'd',
      roomId: 'room',
      name: 'D',
      version: 1,
      room,
      scene: {
        ...surfaceScene(),
        items: [
          {
            id: 'item',
            productId: 'p',
            variantId: null,
            assetVersion: 1,
            position: { x: 1, y: 0, z: 1 },
            rotationY: 0,
            anchor: 'FLOOR',
            origin: 'MANUAL',
          },
        ],
      },
      products: [],
    });
    useEditorStore.setState({ sheet, sheetSnap });
  };
  const state = () => useEditorStore.getState();
  afterEach(() => vi.unstubAllGlobals());

  it('openSheet: default for a new panel, keeps a re-opened one, lifts small', () => {
    reset();
    state().openSheet('lighting');
    expect(state().sheetSnap).toBe('half');
    state().setSheetSnap('full');
    state().openSheet('lighting', { target: { kind: 'floor' } });
    expect(state().sheetSnap).toBe('full');
    state().setSheetSnap('small');
    state().openSheet('lighting');
    expect(state().sheetSnap).toBe('half');
    state().openSheet('cost');
    expect(state().sheetSnap).toBe('full');
    state().setSheetSnap('half');
    state().openSheet('catalog');
    expect(state().sheetSnap).toBe('full');
    state().setSheetSnap('half');
    state().openSheet('catalog'); // an explicit catalogue open is a new session
    expect(state().sheetSnap).toBe('full');
  });
  it('openCatalog, startReplace and startReplaceCaptured open the catalogue full, even over a half one', () => {
    reset('catalog', 'half');
    state().openCatalog('oturma');
    expect(state().sheetSnap).toBe('full');
    reset('catalog', 'small');
    state().startReplace('item');
    expect(state().sheetSnap).toBe('full');
    reset('floor', 'small');
    state().startReplaceCaptured('scan');
    expect(state().sheet).toBe('catalog');
    expect(state().sheetSnap).toBe('full');
  });
  it('the wall-pick exits open their panel at its default', () => {
    reset('wall', 'small');
    state().startWallPick();
    state().cancelWallPick();
    expect([state().sheet, state().sheetSnap]).toEqual(['wall', 'half']);
    reset('wall', 'full');
    state().startWallPick();
    state().finishWallPick(0, 1);
    expect([state().sheet, state().sheetSnap]).toEqual(['wall', 'half']);
    reset('wall', 'full');
    state().startWallPick();
    state().finishStructurePick('column', 0.5);
    expect([state().sheet, state().sheetSnap]).toEqual(['wall', 'half']);
    reset('openings', 'small');
    state().startWallPick({ kind: 'opening', type: 'DOOR' });
    state().finishWallPick(0, 1);
    expect([state().sheet, state().sheetSnap]).toEqual(['openings', 'half']);
  });
  it('setSheetSnap is a viewer action: the read-only cost sheet can be dragged', () => {
    reset();
    useEditorStore.setState({ readOnly: true });
    state().openSheet('cost');
    state().setSheetSnap('small');
    expect(state().sheetSnap).toBe('small');
    useEditorStore.setState({ readOnly: false });
  });
  it('collapseSheetAfterPick drops the expected phone sheet to small; desktop, other sheets and S3 retargets do not', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    reset('floor', 'half');
    state().selectShell({ kind: 'wall', index: 1 }); // S3: a canvas retarget never touches the snap
    expect(state().sheetSnap).toBe('half');
    state().collapseSheetAfterPick('wall'); // N1: another sheet is open now
    expect(state().sheetSnap).toBe('half');
    state().collapseSheetAfterPick('floor');
    expect(state().sheetSnap).toBe('small');
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    reset('floor', 'half');
    state().collapseSheetAfterPick('floor');
    expect(state().sheetSnap).toBe('half');
  });
});
