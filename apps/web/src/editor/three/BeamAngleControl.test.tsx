// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SPOT_PRODUCT_ID } from '@keyif/scene-engine';
import { type PlacedItem, type SceneDocument, emptyScene } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { BeamAngleControl } from './BeamAngleControl';
import { loadScene, product } from '../recessTestKit';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { deg?: number }) => (o?.deg === undefined ? key : `${key}:${o.deg}`) }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** CV2-20 20d, spec 8 and 14.16.8: the toolbar beam control replaces the cone-angle field. */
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
});

const spot = (id: string) =>
  product(id, { anchorType: 'CEILING', allowedAnchors: ['CEILING'], fixtureType: 'SPOT', categorySlug: 'spot', width: 0.1, depth: 0.1, height: 0.035 });
const itemOf = (productId: string): PlacedItem => ({
  id: 'item',
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x: 3, y: 2.9, z: 3 },
  rotationY: 0,
  anchor: 'CEILING',
  origin: 'MANUAL',
});

function show(productId: string, fixtures: SceneDocument['lighting']['fixtures']) {
  const scene: SceneDocument = {
    ...emptyScene('r'),
    items: [itemOf(productId)],
    lighting: { preset: 'DAYLIGHT', fixtureItemId: null, ...(fixtures ? { fixtures } : {}) },
  };
  loadScene(scene, [spot(productId)]);
  act(() => root.render(<BeamAngleControl item={itemOf(productId)} scene={useEditorStore.getState().scene} />));
}
const select = () => host.querySelector('select');
const number = () => host.querySelector('input[type="number"]') as HTMLInputElement | null;

describe('a product with a light spec: its own beams in a list', () => {
  it('shows 100 for a legacy item at the default half-angle and lists only the product options, labelled', () => {
    show(DEFAULT_SPOT_PRODUCT_ID, undefined);
    const el = select()!;
    expect(el.getAttribute('aria-label')).toBe('editor.beamAngle');
    expect(el.value).toBe('100');
    expect([...el.options].map((o) => o.textContent)).toEqual(['editor.beamNarrow:24', 'editor.beamPlain:36', 'editor.beamMedium:60', 'editor.beamWide:100']);
    expect(number()).toBeNull();
  });

  it('a legacy angle that is not an option shows its full angle as an extra entry; nothing is written', () => {
    show(DEFAULT_SPOT_PRODUCT_ID, [{ itemId: 'item', on: true, intensity: 1, angle: 40 }]);
    expect(select()!.value).toBe('80');
    expect(select()!.options).toHaveLength(5);
    expect(useEditorStore.getState().scene!.lighting.fixtures).toEqual([{ itemId: 'item', on: true, intensity: 1, angle: 40 }]);
  });

  it('choosing a beam writes `beam` and removes the legacy angle', () => {
    show(DEFAULT_SPOT_PRODUCT_ID, [{ itemId: 'item', on: true, intensity: 1, angle: 40 }]);
    const el = select()!;
    act(() => {
      el.value = '36';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(useEditorStore.getState().scene!.lighting.fixtures).toEqual([{ itemId: 'item', on: true, intensity: 1, beam: 36 }]);
  });
});

describe('a product without a spec keeps the numeric field, in the FULL angle', () => {
  it('shows 100 for a stored half-angle of 50 and 150 above the cap, and has no list', () => {
    show('plain-spot', undefined);
    expect(number()!.value).toBe('100');
    expect(number()!.getAttribute('aria-label')).toBe('editor.beamAngle');
    expect(select()).toBeNull();
    show('plain-spot', [{ itemId: 'item', on: true, intensity: 1, angle: 80 }]);
    expect(number()!.value).toBe('150');
  });

  it('shows the beam when there is one, so the old half-angle field is gone whenever `beam` is present', () => {
    show('plain-spot', [{ itemId: 'item', on: true, intensity: 1, beam: 36, angle: 80 }]);
    expect(number()!.value).toBe('36');
  });

  it('committing a value writes `beam` (clamped 10..150) and removes the angle', () => {
    show('plain-spot', [{ itemId: 'item', on: true, intensity: 1, angle: 30 }]);
    const input = number()!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      input.focus();
      set.call(input, '200');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => input.blur());
    expect(useEditorStore.getState().scene!.lighting.fixtures).toEqual([{ itemId: 'item', on: true, intensity: 1, beam: 150 }]);
  });
});
