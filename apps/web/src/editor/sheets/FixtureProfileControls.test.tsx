// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { RoomDocumentSchema, type FixtureLight, type PlacedItem } from '@keyif/scene-schema';
import { LIGHT_TYPE_ALLOWED_PROFILES } from '@keyif/scene-engine';
import '../../i18n';
import { FixtureProfileControls } from './SpotLightControls';
import { type FixtureProfileProductInfo } from '../lightOptics';

const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'A',
  floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  ceilingHeight: 2.7,
  openings: [],
});

const itemAt = (productId: string, x: number, anchor: PlacedItem['anchor'] = 'CEILING'): PlacedItem => ({
  id: 'i1',
  productId,
  variantId: null,
  assetVersion: 1,
  origin: 'MANUAL',
  position: { x, y: anchor === 'CEILING' ? 2.7 : 0, z: 2 },
  rotationY: 0,
  anchor,
});

describe('S7-02 FixtureProfileControls (Lighting sheet)', () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    host = null;
    root = null;
  });

  function render(product: FixtureProfileProductInfo, light?: FixtureLight, x = 0.5) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const patches: { profileId?: string | null }[] = [];
    act(() =>
      root!.render(
        <FixtureProfileControls
          item={itemAt(product.id, x, product.fixtureType === 'FLOOR_LAMP' ? 'FLOOR' : 'CEILING')}
          product={product}
          light={light}
          name="Lamba"
          room={room}
          onChange={(p) => patches.push(p)}
        />,
      ),
    );
    return { host: host!, patches };
  }

  it('shows only allowed profiles for a FLOOR_LAMP and switches cleanly', () => {
    const { host, patches } = render({ id: 'p-floor', fixtureType: 'FLOOR_LAMP', categorySlug: 'lambader' });
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('button[data-profile-id]')];
    expect(buttons.map((b) => b.dataset.profileId)).toEqual([...LIGHT_TYPE_ALLOWED_PROFILES['floor-lamp']]);
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('true');

    act(() => buttons[1]!.click());
    expect(patches).toEqual([{ profileId: 'uplight-floor' }]);
  });

  it('shows manufacturer IES chip first when product carries customIes and resets profileId to null on click', () => {
    const product: FixtureProfileProductInfo = {
      id: 'p-pendant',
      fixtureType: 'PENDANT',
      categorySlug: 'avize-sarkit',
      lightSpec: {
        lightType: null,
        profileId: null,
        lumens: 1200,
        cct: 2700,
        customIes: {
          url: 'https://cdn.example/products/p-pendant/ies/m.ies',
          filename: 'm.ies',
          sha256: 'a'.repeat(64),
          sourceUrl: 'https://vendor.example/m.ies',
          licenceTerms: 'CC0',
          uploadedAt: '2026-12-08T00:00:00.000Z',
        },
      },
    };
    const { host, patches } = render(product, { itemId: 'i1', on: true, intensity: 1, profileId: 'globe-omni' });
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('button[data-profile-id]')];
    expect(buttons[0]?.dataset.profileId).toBe('custom');
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelector('button[data-profile-id="globe-omni"]')?.getAttribute('aria-pressed')).toBe('true');

    act(() => buttons[0]!.click());
    expect(patches).toEqual([{ profileId: null }]);
  });

  it('disables wallwasher chip for a downlight far from any wall', () => {
    const product: FixtureProfileProductInfo = {
      id: 'p-down',
      fixtureType: 'SPOT',
      asset: { recessShape: 'CIRCLE' },
    };
    const { host, patches } = render(product, undefined, 2.5); // centre of 5x4 room: > 0.9 m from every wall
    const ww = host.querySelector<HTMLButtonElement>('button[data-profile-id="wallwasher"]')!;
    expect(ww.getAttribute('aria-disabled')).toBe('true');
    act(() => ww.click());
    expect(patches).toEqual([]);
  });
});
