import { describe, expect, it } from 'vitest';
import { type PlacedItem, type RoomDocument, emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { familySwapRefusal, useEditorStore } from './editor.store';

/** CV3-01a-2 review C-F3 and C-F5: configured items are never swapped or remounted; the stored baseline applies. */
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const product = (id: string, extra: Partial<EditorProduct> = {}): EditorProduct => ({
  displayOnly: false,
  id, slug: id, name: id, price: 0, currency: 'TRY', width: 0.6, depth: 0.56, height: 0.72, anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR', 'WALL'], categorySlug: 'mutfak-dolabi', fixtureType: 'NONE', thumbnailUrl: null, available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [], familyId: 'fam', familyAxis: 'SIZE',
  asset: { id: `${id}-a`, version: 1, tier: 'T', glbUrl: `https://example.test/${id}.glb` },
  currentValidatedAsset: { id: `${id}-a`, version: 1, tier: 'T', glbUrl: `https://example.test/${id}.glb` },
  assetVersions: [], ...extra,
});
const config = { templateRev: 1, width: 0.6, height: 0.72, depth: 0.56, options: {} };
const item = (id: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId: 'module', variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 1.5 }, rotationY: 0,
  anchor: 'FLOOR', origin: 'MANUAL', ...extra,
});
const load = (items: PlacedItem[], kitchenRuns?: { id: string }[]) =>
  useEditorStore.getState().load({
    designId: 'd', roomId: 'r', name: 'D', version: 1, room,
    scene: {
      ...emptyScene('r'), items,
      ...(kitchenRuns ? { kitchenRuns: kitchenRuns.map((r) => ({ ...r, kind: 'BASE' as const, wall: { wallId: 'w' }, fixedEnd: 'START' as const, inset: 0 })) } : {}),
    },
    products: [product('module'), product('sibling')],
  });

describe('configured items are not swapped or remounted (C-F3)', () => {
  it.each([
    ['config', { config }],
    ['runId', { config, runId: 'r1' }],
    ['slot', { slot: { hostItemId: 'host', key: 'oven' } }],
  ])('refuses replace, family swap and remount for an item with %s', (label, extra) => {
    // CV3-03c: a run member is locked first (`editor.run.locked`); other CV3 items keep the swap refusal.
    const reason = label === 'runId' ? 'editor.run.locked' : 'editor.customFurniture.swapRefused';
    load([item('host', { config, position: { x: 1, y: 0, z: 1.5 } }), item('m', extra)], [{ id: 'r1' }]);
    const before = useEditorStore.getState().scene;
    const sibling = useEditorStore.getState().products.sibling!;
    expect(useEditorStore.getState().replaceItem('m', sibling)).toEqual({ ok: false, reason });
    expect(familySwapRefusal({ room, scene: before! }, 'm', sibling, useEditorStore.getState().products.module)).toBe(
      'editor.customFurniture.swapRefused',
    );
    expect(useEditorStore.getState().swapFamilyMember('m', sibling, useEditorStore.getState().products.module)).toMatchObject({
      ok: false, reason,
    });
    expect(useEditorStore.getState().setItemAnchor('m', 'WALL')).toBe(false);
    expect(useEditorStore.getState().placementNotice).toBe(reason);
    expect(useEditorStore.getState().scene).toBe(before);
  });

  it('still replaces an ordinary item', () => {
    load([item('m')]);
    expect(useEditorStore.getState().replaceItem('m', useEditorStore.getState().products.sibling!)).toMatchObject({ ok: true });
  });
});

describe('the editor validates against the stored custom-furniture baseline (C-F5)', () => {
  it('a stored dangling run reference is a WARNING, as on the server; a new one blocks', () => {
    load([item('m', { config, runId: 'gone' })]);
    const issue = () => useEditorStore.getState().validation!.issues.find((i) => i.code === 'RUN_UNKNOWN');
    expect(issue()?.severity).toBe('WARNING');
    useEditorStore.getState().markSaved(2, { ...emptyScene('r'), items: [] });
    expect(issue()?.severity).toBe('BLOCK');
  });
});
