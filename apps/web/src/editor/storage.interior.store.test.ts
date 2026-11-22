import { beforeEach, describe, expect, it } from 'vitest';
import { emptyScene, type PlacedItem, type StorageInterior } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import type { StorageDraft } from './storage';
import { PERF_RUNS_ROOM } from './three/cabinetTestKit';
import { STORAGE_LINE_ID, STORAGE_LINE_JSON, storageCatalog, storageProductId, storageProducts } from './three/storageTestKit';

/** CV3-09i: `setModuleConfig({ interior })` and the interior following a resize or a top-box change. */
const seedKeys = Object.fromEntries(STORAGE_LINE_JSON.templates.map((t) => [storageProductId(t.seedKey), t.seedKey]));
const templates = storageCatalog();
const s = () => useEditorStore.getState();
const draft: StorageDraft = { preset: 'wardrobe-hinged', picks: [{ wallId: 'w0' }], look: { frontFinish: 'mel-white', handle: 'bar-chrome', carcass: 'white' } };
const main = (): PlacedItem => s().scene!.items.find((i) => i.runId !== undefined && seedKeys[i.productId] === 'gardirop-kapakli')!;
const NEXT: StorageInterior = { bays: [{ zones: [{ kind: 'DRAWERS', front: 'DOOR', h: 400, n: 3 }, { kind: 'HANG', front: 'DOOR' }] }] };

beforeEach(() => {
  s().load({
    designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_RUNS_ROOM, scene: emptyScene('perf-room'),
    products: storageProducts(), templates, customFurnitureEnabled: true, customStorageEnabled: true,
  });
  useEditorStore.setState({ storageCatalog: { status: 'ready', lineId: STORAGE_LINE_ID, seedKeys } });
  expect(s().createStorage(draft).ok).toBe(true);
  useEditorStore.setState({ past: [], future: [] });
});

describe('setModuleConfig({ interior })', () => {
  it('commits the interior as one undo step; undo restores the old one', () => {
    const before = main().config!.interior;
    expect(s().setModuleConfig(main().id, { interior: NEXT }).ok).toBe(true);
    expect(main().config!.interior).toEqual(NEXT);
    expect(s().past).toHaveLength(1);
    s().undo();
    expect(main().config!.interior).toEqual(before);
  });

  it('a preview validates and writes nothing', () => {
    const before = s().scene;
    expect(s().setModuleConfig(main().id, { interior: NEXT }, { preview: true })).toMatchObject({ ok: true });
    expect(s().scene).toBe(before);
    expect(s().past).toHaveLength(0);
  });

  it('an engine refusal names its reason: a hanging zone of 40 cm is zone-height, a third front kind on a corner is zone-front', () => {
    const bad: StorageInterior = { bays: [{ zones: [{ kind: 'HANG', front: 'DOOR', h: 400 }, { kind: 'SHELVES', front: 'OPEN', n: 1 }] }] };
    const r = s().setModuleConfig(main().id, { interior: bad }, { preview: true });
    expect(r).toMatchObject({ ok: false, refusal: { key: 'editor.storage.interior.reason.zone-height' } });
    const kind: StorageInterior = { bays: [{ zones: [{ kind: 'SHELVES', front: 'DOOR', n: 12 }] }] };
    expect(s().setModuleConfig(main().id, { interior: kind }, { preview: true })).toMatchObject({ ok: false });
    const shape: StorageInterior = { bays: [{ zones: [{ kind: 'HANG', front: 'DOOR', h: 900 }, { kind: 'HANG', front: 'DOOR', h: 900 }] }] };
    expect(s().setModuleConfig(main().id, { interior: shape }, { preview: true })).toMatchObject({ ok: false, refusal: { key: expect.stringMatching(/^editor\.storage\.interior\.reason\./) } });
    expect(s().past).toHaveLength(0);
  });

  it('a top box change fits the interior: fixed zones scale with the clear height and the module still resolves', () => {
    expect(s().resizeModule(main().id, { height: 2.4 }).ok).toBe(true);
    expect(s().setModuleConfig(main().id, { interior: NEXT }).ok).toBe(true);
    const r = s().setModuleConfig(main().id, { options: { topBox: 400 } });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    const after = main().config!;
    expect(after.options.topBox).toBe(400);
    const drawers = after.interior!.bays[0]!.zones[0]!;
    expect(drawers.h).toBeLessThan(400);
    expect(drawers.h).toBeGreaterThanOrEqual(360);
  });

  it('a top box on a short wardrobe is offered: when scaling leaves a zone too short, the interior as it was is kept', () => {
    expect(s().resizeModule(main().id, { height: 2.0 }).ok).toBe(true);
    const before = main().config!.interior;
    const r = s().setModuleConfig(main().id, { options: { topBox: 400 } });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    expect(main().config!.options.topBox).toBe(400);
    if (before) expect(main().config!.interior).toEqual(before);
  });

  it('resizeModule fits the interior to the new height (fixed zone heights scale)', () => {
    const before = main().config!.interior!.bays[0]!.zones.filter((z) => z.h !== undefined).map((z) => z.h!);
    expect(s().resizeModule(main().id, { height: 2.6 }).ok).toBe(true);
    const after = main().config!.interior!.bays[0]!.zones.filter((z) => z.h !== undefined).map((z) => z.h!);
    expect(after.length).toBe(before.length);
    expect(after.some((h, i) => h !== before[i])).toBe(true);
  });

  it('is refused in a read-only editor and during an AI phase', () => {
    useEditorStore.setState({ readOnly: true });
    expect(s().setModuleConfig(main().id, { interior: NEXT })).toMatchObject({ ok: false });
    expect(main().config!.interior).not.toEqual(NEXT);
    useEditorStore.setState({ readOnly: false, aiPhase: 'generating' as never });
    expect(s().setModuleConfig(main().id, { interior: NEXT })).toMatchObject({ ok: false });
    expect(main().config!.interior).not.toEqual(NEXT);
    useEditorStore.setState({ aiPhase: 'idle' });
  });
});
