// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LIGHT_TYPE_ALLOWED_PROFILES } from '@keyif/scene-engine';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { loadScene, product } from '../recessTestKit';
import { BeamAngleControl } from './BeamAngleControl';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const itemOf = (productId: string, x = 0.5): PlacedItem => ({
  id: 's1',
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

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('S7-02 BeamAngleControl (unified spot profile selector)', () => {
  it('lists only allowed profiles for a spot and writes profileId on change', () => {
    const p = product('p-spot', { fixtureType: 'SPOT', anchorType: 'CEILING', categorySlug: 'spot' });
    const item = itemOf('p-spot');
    loadScene({ ...emptyScene('r'), items: [item] }, [p], room);

    act(() => root.render(<BeamAngleControl item={item} scene={useEditorStore.getState().scene} />));
    const select = host.querySelector('select')!;
    expect(select.value).toBe('analytic');
    expect([...select.options].filter((o) => !o.disabled).map((o) => o.value)).toEqual([...LIGHT_TYPE_ALLOWED_PROFILES.spot]);

    act(() => {
      select.value = 'spot-36';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(useEditorStore.getState().scene!.lighting.fixtures?.[0]?.profileId).toBe('spot-36');
  });

  it('includes manufacturer IES option and disables wallwasher when far from any wall', () => {
    const p = product('p-down', {
      fixtureType: 'SPOT',
      anchorType: 'CEILING',
      categorySlug: 'spot',
      asset: {
        id: 'a1',
        version: 1,
        tier: 'TIER_1',
        glbUrl: null,
        mobileGlbUrl: null,
        heightMap: null,
        boundsWidth: 0.1,
        boundsDepth: 0.1,
        boundsHeight: 0.05,
        recessDepth: 0.04,
        recessShape: 'CIRCLE',
      },
      lightSpec: {
        lightType: null,
        profileId: null,
        lumens: null,
        cct: null,
        customIes: {
          url: 'https://cdn.example/m.ies',
          filename: 'm.ies',
          sha256: 'a'.repeat(64),
          sourceUrl: 'https://vendor.example/m.ies',
          licenceTerms: 'CC0',
          uploadedAt: '2026-12-08T00:00:00.000Z',
        },
      },
    });
    const item = itemOf('p-down', 3.0); // centre of 6x5 room -> far from wall
    loadScene({ ...emptyScene('r'), items: [item] }, [p], room);

    act(() => root.render(<BeamAngleControl item={item} scene={useEditorStore.getState().scene} />));
    const select = host.querySelector('select')!;
    expect(select.options[0]!.value).toBe('');
    expect(select.value).toBe('');
    const wwOpt = [...select.options].find((o) => o.value === 'wallwasher')!;
    expect(wwOpt.disabled).toBe(true);
  });
});
