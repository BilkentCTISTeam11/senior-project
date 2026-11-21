import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { applyLook, applyModuleLook, applyRunParts, isRefusal, modeOf } from './kitchenLook';
import { priceOfScene } from './kitchenPrice';
import { LINE_ID, lineCatalog, lineProducts } from './three/cabinetTestKit';

/** CV3-05a5b (commit 1): the pure look reducers equal the store actions, and an option's delta equals the real change. */
const templates = lineCatalog();
const products = lineProducts();
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(3, 2.4), ceilingHeight: 2.6,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
};
const s = () => useEditorStore.getState();
const price = (scene = s().scene!) => priceOfScene(s(), scene);

/** The golden kitchen: an L, a slotted guest in a base host, and one module whose stored config no longer resolves. */
function golden() {
  s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: emptyScene('r'), products, templates, customFurnitureEnabled: true });
  useEditorStore.setState({ kitchenCatalog: { status: 'ready', lineId: LINE_ID } });
  expect(s().createKitchen({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }], fridge: { kind: 'SOLO', width: 0.7 } }).ok).toBe(true);
  const scene = s().scene!;
  const members = scene.items.filter((i) => i.runId !== undefined && i.config && templates.get(i.productId)!.revisions.get(1)!.finishKinds.includes('frontFinish') && i.config.frontFinish);
  const host = members[0]!;
  const broken = members[1]!;
  const guest: PlacedItem = { ...host, id: 'guest', slot: { hostItemId: host.id, key: 'oven' }, config: { ...host.config!, frontFinish: 'walnut' } };
  const items = scene.items.map((i) => (i.id === broken.id ? { ...i, config: { ...i.config!, width: 9 } } : i)).concat(guest);
  useEditorStore.setState({ scene: { ...scene, items }, past: [], future: [] });
  return { host, broken, guest };
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

describe('applyLook / applyRunParts (pure, same result as the store actions)', () => {
  it('skips a slotted guest and a module whose config does not resolve; setLook writes exactly the reducer output', () => {
    const { broken, guest } = golden();
    const before = s().scene!;
    const out = applyLook(before, templates, 'kitchen', { frontFinish: 'oak-light' });
    expect(out.skipped).toBeGreaterThanOrEqual(1);
    expect(out.scene.items.find((i) => i.id === guest.id)!.config!.frontFinish).toBe('walnut');
    expect(out.scene.items.find((i) => i.id === broken.id)!.config!.frontFinish).toBe(broken.config!.frontFinish);
    expect(s().setLook('kitchen', { frontFinish: 'oak-light' })).toMatchObject({ ok: true, lookSkipped: out.skipped });
    const after = s().scene!;
    const strip = (x: typeof after) => x.items.map((i) => [i.id, i.config?.frontFinish, i.config?.templateRev]);
    expect(strip(after)).toEqual(strip(out.scene));
    expect(after.kitchenRuns!.map((r) => r.plinth?.finish)).toEqual(out.scene.kitchenRuns!.map((r) => r.plinth?.finish));
  });

  it('delta == price(after) − price(before) on the reducer output, and equals the real change after the store action', () => {
    golden();
    const before = s().scene!;
    for (const [kind, id] of [['frontFinish', 'lake-green-deep'], ['handle', 'bar-gold'], ['carcass', 'black-matt'], ['frontFinish', 'white-gloss']] as const) {
      const preview = applyLook(before, templates, 'kitchen', { [kind]: id }).scene;
      const delta = price(preview).mid - price(before).mid;
      useEditorStore.setState({ scene: before, past: [], future: [] });
      expect(s().setLook('kitchen', { [kind]: id }).ok).toBe(true);
      expect(price().mid - price(before).mid).toBe(delta);
    }
    // The dear fronts really cost more; a tier-0 swap within the same tier is "Dahil" (0).
    expect(price(applyLook(before, templates, 'kitchen', { frontFinish: 'lake-green-deep' }).scene).mid).toBeGreaterThan(price(before).mid);
  });

  it('worktop through applyRunParts moves the total like setRunParts; module scope through applyModuleLook like setModuleConfig', () => {
    const { host } = golden();
    const before = s().scene!;
    const worktop = applyRunParts(before, templates, 'kitchen', { worktop: 'porcelain-marble' });
    const delta = price(worktop).mid - price(before).mid;
    expect(delta).not.toBe(0);
    const mod = applyModuleLook(before, templates, host.id, { frontFinish: 'lake-navy-deep' });
    expect(isRefusal(mod)).toBe(false);
    const modDelta = price(mod as typeof before).mid - price(before).mid;
    expect(s().setModuleConfig(host.id, { frontFinish: 'lake-navy-deep' }).ok).toBe(true);
    expect(price().mid - price(before).mid).toBe(modDelta);
    expect(isRefusal(applyModuleLook(before, templates, 'nope', { handle: 'bar-gold' }))).toBe(true);
  });

  it('modeOf: the most common value, ties to the first seen', () => {
    expect(modeOf(['a', 'b', 'b', undefined])).toBe('b');
    expect(modeOf(['a', 'b'])).toBe('a');
    expect(modeOf([])).toBeUndefined();
  });
});
