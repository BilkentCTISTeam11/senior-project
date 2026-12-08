// @vitest-environment jsdom
import { registerSurfaceCameraTarget } from './surfaceCamera';
import { PlacementNotice } from './PlacementNotice';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { useEditorStore } from './editor.store';
import { SurfacePlacementUI } from './SurfacePlacementUI';
import { rectangularRoomPolygon, type SceneDocument } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const hostProduct: EditorProduct = {
  displayOnly: false,
  id: 'host-p',
  slug: 'host',
  name: 'Host',
  price: 1,
  currency: 'TRY',
  width: 1,
  depth: 1,
  height: 1,
  anchorType: 'FLOOR',
  carriesItems: true,
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  assetVersions: [],
  asset: { id: 'asset', version: 1, tier: 'TIER_1', glbUrl: '/inert.glb' },
};
const lamp = {
  ...hostProduct,
  id: 'lamp-p',
  width: 0.2,
  depth: 0.2,
  height: 0.3,
  anchorType: 'SURFACE' as const,
  carriesItems: false,
};
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const scene: SceneDocument = {
    schemaVersion: 1,
    roomId: 'r',
    items: ['a', 'b'].map((id, index) => ({
      id,
      productId: hostProduct.id,
      anchor: 'FLOOR',
      variantId: null,
      assetVersion: 1,
      origin: 'MANUAL',
      rotationY: 0,
      position: { x: 2 + index * 2, y: 0, z: 2 },
    })),
    floor: { key: 'floor/oak-light' },
    defaultWall: { key: 'wall/paint-white' },
    walls: [],
    openings: [],
    lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
  };
  useEditorStore.getState().load({
    designId: 'd',
    roomId: 'r',
    name: 'test',
    version: 1,
    room: {
      schemaVersion: 1,
      source: 'CONFIGURATOR_RECT',
      originClass: 'C',
      floorPolygon: rectangularRoomPolygon(8, 8),
      ceilingHeight: 3,
      openings: [],
      capturedObjects: [],
      raisedAreas: [],
      ceilingAreas: [],
    },
    scene,
    products: [hostProduct, lamp],
  });
  registerSurfaceCameraTarget(() => ({ x: 2, z: 2 }));
  useEditorStore.setState({ cameraMode: 'ORBIT' });
  act(() =>
    root.render(
      <>
        <SurfacePlacementUI />
        <PlacementNotice />
      </>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const key = (value: string) =>
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }));
  });
describe('surface picker accessibility', () => {
  it('announces host picking, cycles with arrows, places with Enter and cancels with Escape', () => {
    act(() => {
      useEditorStore.getState().addItem(lamp);
    });
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'editor.surface.prompt',
    );
    key('ArrowRight');
    expect(useEditorStore.getState().surfacePick!.preview!.parentItemId).toBe('b');
    key('Enter');
    expect(useEditorStore.getState().scene!.items[2]!.parentItemId).toBe('b');
    expect(useEditorStore.getState().past).toHaveLength(1);
    act(() => {
      useEditorStore.getState().addItem(lamp);
    });
    key('Escape');
    expect(useEditorStore.getState().surfacePick).toBeNull();
    expect(useEditorStore.getState().scene!.items).toHaveLength(3);
  });
  it('announces absent supporting hosts and shows no placement controls', () => {
    act(() => {
      useEditorStore.setState({ scene: { ...useEditorStore.getState().scene!, items: [] } });
      useEditorStore.getState().addItem(lamp);
    });
    expect(container.textContent).toContain('editor.surface.noHost');
    expect(container.querySelector('[aria-label="editor.surface.next"]')).toBeNull();
  });
  it('focuses, traps focus in and cancels/confirms the in-app cascade dialog', () => {
    act(() => {
      useEditorStore.getState().addItem(lamp);
      useEditorStore.getState().placeSurface();
      useEditorStore.getState().requestRemoveItem('a');
    });
    const dialog = container.querySelector('[role="dialog"]')!;
    const buttons = dialog.querySelectorAll<HTMLButtonElement>('button');
    expect(document.activeElement).toBe(buttons[0]);
    act(() =>
      buttons[0]!.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(document.activeElement).toBe(buttons[1]);
    act(() =>
      buttons[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(useEditorStore.getState().scene!.items).toHaveLength(3);
    act(() => useEditorStore.getState().requestRemoveItem('a'));
    act(() => container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')[1]!.click());
    expect(useEditorStore.getState().scene!.items).toHaveLength(1);
  });
});

it('does not hijack Enter on a banner button, link or radio', () => {
  act(() => {
    useEditorStore.getState().addItem(lamp);
  });
  const button = container.querySelector<HTMLButtonElement>('[aria-label="editor.surface.next"]')!;
  act(() =>
    button.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    ),
  );
  expect(useEditorStore.getState().scene!.items).toHaveLength(2);
  expect(useEditorStore.getState().surfacePick).not.toBeNull();
  act(() => button.click());
  expect(useEditorStore.getState().surfacePick!.index).toBe(1);
  for (const element of [document.createElement('a'), document.createElement('div')]) {
    element.setAttribute('role', 'radio');
    container.append(element);
    act(() =>
      element.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      ),
    );
    expect(useEditorStore.getState().surfacePick).not.toBeNull();
  }
});
it('keeps one notice live region, dismisses it, expires it and clears it on edits/selection/sheets', () => {
  vi.useFakeTimers();
  const region = container.querySelector('[role="status"]:not([data-testid="surface-picker"])')!;
  act(() => useEditorStore.setState({ placementNotice: 'editor.surface.rotationRefused' }));
  expect(region.textContent).toContain('editor.surface.rotationRefused');
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="common.close"]')!.click());
  expect(region.textContent).toBe('');
  act(() => useEditorStore.setState({ placementNotice: 'editor.surface.rotationRefused' }));
  act(() => vi.advanceTimersByTime(6000));
  expect(region.textContent).toBe('');
  for (const change of [
    () => useEditorStore.getState().select('a'),
    () => useEditorStore.getState().openSheet('room'),
    () => useEditorStore.getState().commit((scene) => ({ ...scene, floor: { key: 'floor/new' } })),
  ]) {
    act(() => useEditorStore.setState({ placementNotice: 'editor.surface.rotationRefused' }));
    act(change);
    expect(region.textContent).toBe('');
  }
  expect(container.querySelector('[role="status"]:not([data-testid="surface-picker"])')).toBe(
    region,
  );
});
it('uses touch instructions instead of keyboard instructions', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  act(() => {
    useEditorStore.getState().addItem(lamp);
  });
  expect(container.textContent).toContain('editor.surface.touchPrompt');
  expect(container.textContent).not.toContain('editor.surface.prompt');
});

it('a phone-sized window gets the touch copy even without a touch pointer, and Cancel is always there', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width') }));
  act(() => {
    useEditorStore.getState().addItem(lamp);
  });
  expect(container.textContent).toContain('editor.surface.touchPrompt');
  expect(container.textContent).not.toContain('editor.surface.prompt');
  const banner = container.querySelector<HTMLElement>('[data-testid="surface-picker"]')!;
  // The banner stops short of the tool rail on the right edge (390 px), and only fills the width from md up.
  expect(banner.className).toContain('right-[var(--tool-rail-clearance)]');
  expect(banner.className).toContain('md:inset-x-3');
  const cancel = container.querySelector<HTMLButtonElement>('[data-testid="surface-cancel"]')!;
  expect(cancel.textContent).toBe('common.cancel');
  act(() => cancel.click());
  expect(useEditorStore.getState().surfacePick).toBeNull();
});

it('keeps the picker live region mounted and swaps its text across entry, hover, cancel and place', () => {
  const banner = container.querySelector('[data-testid="surface-picker"]')!;
  expect(banner.getAttribute('role')).toBe('status');
  expect(banner.textContent).toBe('');
  act(() => {
    useEditorStore.getState().addItem(lamp);
  });
  expect(banner.textContent).toContain('editor.surface.prompt');
  const preview = useEditorStore.getState().surfacePick!.preview;
  act(() =>
    useEditorStore
      .getState()
      .previewSurface({ x: 7, y: 4, z: 7 }, { x: 0, y: -1, z: 0 }, { hover: true }),
  );
  expect(banner.textContent).toContain('editor.surface.hoverHost');
  expect(banner.textContent).not.toContain('editor.surface.tapHost');
  expect(useEditorStore.getState().surfacePick!.preview).toBe(preview);
  expect(
    [...banner.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'editor.surface.place',
    )!.disabled,
  ).toBe(false);
  act(() => useEditorStore.getState().cancelSurfacePick());
  expect(banner.textContent).toBe('');
  act(() => {
    useEditorStore.getState().addItem(lamp);
    useEditorStore.getState().placeSurface();
  });
  expect(banner.textContent).toBe('');
  expect(container.querySelector('[data-testid="surface-picker"]')).toBe(banner);
});

it('CV3-09s-5: names the shelf level of a storage spot, keeps 44 px steppers and stays axe-clean', async () => {
  act(() => {
    useEditorStore.getState().addItem(lamp);
  });
  const pick = useEditorStore.getState().surfacePick!;
  const cell = { bay: 2 } as never;
  const spots = [
    { ...pick.spots[0]!, hostId: 'a' },
    { ...pick.spots[0]!, hostId: 'a', shelf: { zone: 'b2z1', cell: 2 }, cell, level: 3 },
  ];
  act(() => useEditorStore.setState({ surfacePick: { ...pick, spots, index: 1 } }));
  const label = container.querySelector('[data-testid="surface-pick-label"]')!;
  expect(label.textContent).toContain('editor.surface.shelfLevel');
  expect(label.textContent).toContain('2 / 2');
  act(() => useEditorStore.setState({ surfacePick: { ...pick, spots, index: 0 } }));
  expect(label.textContent).toContain('editor.surface.topLevel');
  for (const name of ['editor.surface.previous', 'editor.surface.next'])
    expect(container.querySelector(`button[aria-label="${name}"]`)!.className).toContain('min-h-11');
  const results = await axe(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  expect(results.violations).toEqual([]);
});
