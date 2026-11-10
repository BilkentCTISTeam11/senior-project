// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SPOT_PRODUCT_ID } from '@keyif/scene-engine';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { renderCapabilities } from '../lightOptics';
import { loadScene, product } from '../recessTestKit';
import { RoomSheet } from './StyleSheets';

vi.mock('../../lib/device', () => ({ deviceTier: () => 'desktop', isTouchFirst: () => false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** CV2-20 20d: the per-spot beam, optic and colour temperature choices in the Lighting sheet, in Turkish, only for what each product accepts. */
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 5),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const spot = (id: string, name: string) =>
  product(id, { name, anchorType: 'CEILING', allowedAnchors: ['CEILING'], fixtureType: 'SPOT', categorySlug: 'spot', width: 0.1, depth: 0.1, height: 0.035 });
const itemOf = (id: string, productId: string, x: number): PlacedItem => ({
  id,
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
let client: QueryClient;
beforeEach(async () => {
  renderCapabilities.cookieOptics = false;
  await i18n.changeLanguage('tr');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('min-width: 768px'), addEventListener() {}, removeEventListener() {} }));
  loadScene(
    { ...emptyScene('r'), items: [itemOf('a', DEFAULT_SPOT_PRODUCT_ID, 0.7), itemOf('b', 'plain-spot', 3)] },
    [spot(DEFAULT_SPOT_PRODUCT_ID, 'Spec Spot'), spot('plain-spot', 'Plain Spot')],
    room,
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <RoomSheet tab="lighting" onClose={() => {}} />
      </QueryClientProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  vi.unstubAllGlobals();
  renderCapabilities.cookieOptics = false;
});

const section = (name: string) => [...host.querySelectorAll('section')].find((s) => s.textContent?.includes(name))!;
/** The chips of the group whose accessible name (its caption, with the spot name for screen readers) is `<name> – <caption>`. */
const chips = (el: Element, group: string) =>
  [...el.querySelectorAll('[role="group"]')]
    .filter((g) => host.querySelector(`[id="${g.getAttribute('aria-labelledby')}"]`)?.textContent === group)
    .flatMap((g) => [...g.querySelectorAll('button')].map((b) => b.textContent));
const press = (el: Element, text: string) => act(() => ([...el.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement).click());

describe('Lighting sheet, a spot product with a light spec', () => {
  it('offers its own beams, the optics it accepts (no oval or wall washer yet) and its colour temperatures, in Turkish', () => {
    const s = section('Spec Spot');
    expect(chips(s, 'Spec Spot – Işın açısı')).toEqual(['Dar 24°', '36°', 'Orta 60°', 'Geniş 100°']);
    expect(chips(s, 'Spec Spot – Optik')).toEqual(['Yok', 'Opal / yumuşak', 'Yayıcı lens', 'Petek']);
    expect(chips(s, 'Spec Spot – Renk sıcaklığı')).toEqual(['Sahneye göre', 'Sıcak 2700 K', '3000 K', 'Nötr 4000 K', 'Soğuk 6500 K']);
  });

  it('with the render capability on, the oval lens and the wall washer join; the wall washer is enabled next to a wall', () => {
    renderCapabilities.cookieOptics = true;
    act(() => useEditorStore.setState({ scene: { ...useEditorStore.getState().scene! } }));
    const s = section('Spec Spot');
    expect(chips(s, 'Spec Spot – Optik')).toEqual(['Yok', 'Opal / yumuşak', 'Yayıcı lens', 'Petek', 'Oval lens', 'Duvar yıkayıcı']);
    expect([...s.querySelectorAll('button')].find((b) => b.textContent === 'Duvar yıkayıcı')!.getAttribute('aria-disabled')).toBeNull();
  });

  it('choosing a beam and an optic writes them to the design, and the legacy colour chip works as before', () => {
    const s = section('Spec Spot');
    press(s, 'Dar 24°');
    press(s, 'Petek');
    press(s, 'Nötr 4000 K');
    expect(useEditorStore.getState().scene!.lighting.fixtures).toEqual([
      { itemId: 'a', on: true, intensity: 1, beam: 24, optic: 'HONEYCOMB', colorTemp: 4000 },
    ]);
  });
});

describe('Lighting sheet captions', () => {
  it('each row has a visible muted caption in Turkish, and the wall-washer hint reads as a rule', () => {
    const s = section('Spec Spot');
    const captions = [...s.querySelectorAll('p.text-xs.font-medium')].map((p) => p.textContent);
    expect(captions).toEqual(['Spec Spot – Işın açısı', 'Spec Spot – Optik', 'Spec Spot – Renk sıcaklığı']);
    expect(i18n.t('editor.opticWashFar')).toBe('Duvar yıkayıcı için duvara en fazla 90 cm olmalı');
    expect(i18n.t('editor.opticNotAccepted')).toBe('Önceki ışın açısı/optik bu üründe kullanılamıyor; kaldırıldı.');
  });
});

describe('Lighting sheet, a spot product without a spec keeps today\'s controls', () => {
  it('no beam or optic chips and the three legacy colour chips', () => {
    const s = section('Plain Spot');
    expect(chips(s, 'Plain Spot – Işın açısı')).toEqual([]);
    expect(chips(s, 'Plain Spot – Optik')).toEqual([]);
    expect(chips(s, 'Plain Spot – Renk sıcaklığı')).toEqual(['Sahneye göre', 'Sıcak 2700 K', 'Nötr 4000 K', 'Soğuk 5500 K']);
  });
});
