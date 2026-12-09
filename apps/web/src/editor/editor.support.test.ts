import { describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { validateScene } from '@keyif/scene-engine';
import type * as SceneEngine from '@keyif/scene-engine';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';

vi.mock('@keyif/scene-engine', async (original) => {
  const actual = await original<typeof SceneEngine>();
  return { ...actual, validateScene: vi.fn(actual.validateScene) };
});
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const product: EditorProduct = {
  displayOnly: false,
  id: 'host',
  slug: 'host',
  name: 'Host',
  price: 0,
  currency: 'TRY',
  width: 1,
  depth: 1,
  height: 1,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR', 'WALL'],
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: null,
  assetVersions: [],
};
describe('web support metadata into engine validation input', () => {
  it.each([true, false, undefined])(
    'propagates %s with an absent-field false fallback',
    (carriesItems) => {
      vi.mocked(validateScene).mockClear();
      useEditorStore
        .getState()
        .load({
          designId: 'd',
          roomId: 'r',
          name: 'D',
          version: 1,
          room,
          scene: emptyScene('r'),
          products: [{ ...product, carriesItems }],
        });
      const dims = vi.mocked(validateScene).mock.lastCall![2];
      expect(dims.get('host')).toMatchObject({
        carriesItems: carriesItems ?? false,
        allowedAnchors: ['FLOOR', 'WALL'],
      });
      // Real validator still runs; metadata alone adds no guest behavior or new issues.
      expect(useEditorStore.getState().validation).toMatchObject({ ok: true, issues: [] });
    },
  );
});
