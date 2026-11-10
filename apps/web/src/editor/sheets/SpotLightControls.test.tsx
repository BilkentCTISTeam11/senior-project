// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SPOT_PRODUCT_ID, SPOT_ASSET_BY_PRODUCT_ID } from '@keyif/scene-engine';
import { rectangularRoomPolygon, type FixtureLight, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { renderCapabilities } from '../lightOptics';
import { SpotLightControls } from './SpotLightControls';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { deg?: number }) => (o?.deg === undefined ? key : `${key}:${o.deg}`) }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room = { floorPolygon: rectangularRoomPolygon(6, 5) } as RoomDocument;
const deepId = Object.entries(SPOT_ASSET_BY_PRODUCT_ID).find(([, a]) => a === 'spot-recd-75')![0];
const itemAt = (productId: string, x: number): PlacedItem => ({
  id: 'item',
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y: 2.6, z: 2.5 },
  rotationY: 0,
  anchor: 'CEILING',
  origin: 'MANUAL',
});

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  renderCapabilities.cookieOptics = false;
});

const patches: unknown[] = [];
function show(productId: string, x = 3, light?: FixtureLight) {
  patches.length = 0;
  act(() => root.render(<SpotLightControls item={itemAt(productId, x)} light={light} name="Spot" room={room} onChange={(p) => patches.push(p)} />));
}
const labels = (group: string) =>
  [...host.querySelectorAll(`[role="group"][aria-label="${group}"] button`)].map((b) => b.textContent);
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;

describe('SpotLightControls (Lighting sheet)', () => {
  it('renders nothing for a product without a light spec', () => {
    show('some-other-spot');
    expect(host.innerHTML).toBe('');
  });

  it('beam chips are the product options, the current one pressed; a click writes the beam', () => {
    show(DEFAULT_SPOT_PRODUCT_ID);
    expect(labels('editor.beamAngleFor')).toEqual(['editor.beamNarrow:24', 'editor.beamPlain:36', 'editor.beamMedium:60', 'editor.beamWide:100']);
    expect(button('editor.beamWide:100').getAttribute('aria-pressed')).toBe('true');
    expect(button('editor.beamPlain:36').getAttribute('aria-pressed')).toBe('false');
    act(() => button('editor.beamPlain:36').click());
    expect(patches).toEqual([{ beam: 36 }]);
  });

  it('a stored beam is the pressed chip', () => {
    show(DEFAULT_SPOT_PRODUCT_ID, 3, { itemId: 'item', on: true, intensity: 1, beam: 24 });
    expect(button('editor.beamNarrow:24').getAttribute('aria-pressed')).toBe('true');
    expect(button('editor.beamWide:100').getAttribute('aria-pressed')).toBe('false');
  });

  it('optic chips: None plus the accepted accessories; OVAL and WASH stay hidden while the render cannot draw them', () => {
    show(DEFAULT_SPOT_PRODUCT_ID);
    expect(labels('editor.opticLabel')).toEqual(['editor.optic.none', 'editor.optic.OPAL', 'editor.optic.SPREAD', 'editor.optic.HONEYCOMB']);
    expect(button('editor.optic.none').getAttribute('aria-pressed')).toBe('true');
    act(() => button('editor.optic.HONEYCOMB').click());
    act(() => button('editor.optic.none').click());
    expect(patches).toEqual([{ optic: 'HONEYCOMB' }, { optic: null }]);
  });

  it('the deep anti-glare product offers only the spread lens', () => {
    show(deepId);
    expect(labels('editor.opticLabel')).toEqual(['editor.optic.none', 'editor.optic.SPREAD']);
  });

  it('with the capability on: OVAL and WASH appear; WASH is disabled with a hint when the spot is far from a wall and works near one', () => {
    renderCapabilities.cookieOptics = true;
    show(DEFAULT_SPOT_PRODUCT_ID, 3);
    expect(labels('editor.opticLabel')).toEqual([
      'editor.optic.none',
      'editor.optic.OPAL',
      'editor.optic.SPREAD',
      'editor.optic.HONEYCOMB',
      'editor.optic.OVAL',
      'editor.optic.WASH',
    ]);
    const wash = button('editor.optic.WASH');
    expect(wash.getAttribute('aria-disabled')).toBe('true');
    const hint = host.querySelector(`#${wash.getAttribute('aria-describedby')}`);
    expect(hint?.textContent).toBe('editor.opticWashFar');
    act(() => wash.click());
    expect(patches).toEqual([]);
    show(DEFAULT_SPOT_PRODUCT_ID, 0.6);
    expect(button('editor.optic.WASH').getAttribute('aria-disabled')).toBeNull();
    expect(host.textContent).not.toContain('editor.opticWashFar');
    act(() => button('editor.optic.WASH').click());
    expect(patches).toEqual([{ optic: 'WASH' }]);
  });

  it('chips keep the 44 px touch target class', () => {
    show(DEFAULT_SPOT_PRODUCT_ID);
    for (const b of host.querySelectorAll('button')) expect(b.className).toContain('min-h-11');
  });
});
