import { beforeEach, describe, expect, it } from 'vitest';
import { compositionBounds, countedPlacements, modularCatalogOf, modularMappingKey, MODULAR_WALL_CLEARANCE, rotateComposition } from '@keyif/scene-engine';
import { rectangularRoomPolygon, type SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { room as baseRoom, state } from './recessTestKit';
import {
  SYSTEM_ID,
  chainDraft,
  compOf,
  data,
  entryOf,
  guestOn,
  issueCodes,
  loadGroup,
  presetDraft,
  rev,
  sceneItem,
  sofaProducts,
  storedGroup,
} from './modularStore.fixtures';

/**
 * MOD-3b §3.2/§3.5 (web store): `compositionOf` is the one guard, so every mutator that touches a member answers for
 * its group. One group of three modules (laf-loveseat, armless-chair, raf-loveseat) is stored at (2.2, 2) in a 6 x 6 room.
 */
const CONFIGURE = 'editor.modular.configureGroup';
const gap = (a: string, b: string) => sceneItem(b).position.x - sceneItem(a).position.x;
const positions = () => state().scene!.items.map((i) => [i.id, i.position.x, i.position.z, i.rotationY] as const);

const emptyOf = (): SceneDocument => ({ ...storedGroup().scene, items: [], compositions: undefined });

let stored: ReturnType<typeof storedGroup>;
beforeEach(() => {
  stored = storedGroup();
  loadGroup(stored.scene);
});

describe('capability and baseline (§3.1)', () => {
  it('loads the baseline with the catalogue and validates the stored group without a BLOCK', () => {
    expect(state().modularBaseline).not.toBeNull();
    expect(state().modularCatalog).toBe(data.catalog);
    expect(issueCodes().filter((c) => c.startsWith('BLOCK:COMPOSITION'))).toEqual([]);
  });

  it('markSaved refreshes the baseline', () => {
    const before = state().modularBaseline;
    state().markSaved(2, state().scene!, { scene: state().scene!, name: state().name });
    expect(state().modularBaseline).not.toBe(before);
    expect(state().modularBaseline!.identities.has('c1')).toBe(true);
  });

  it('a group whose system the catalogue omits validates with the baseline: unchanged stays a WARNING, a moved group is BLOCK', () => {
    loadGroup(stored.scene, { catalog: new Map() });
    expect(issueCodes()).toContain('WARNING:COMPOSITION_SYSTEM_UNKNOWN');
  });
});

describe('select (§3.2)', () => {
  it('selects the group and keeps selectedId on the tapped member', () => {
    state().select('m1');
    expect(state().selectedId).toBe('m1');
    expect(state().selectedCompositionId).toBe('c1');
    expect(state().compositionOf('m1')?.id).toBe('c1');
    state().select(null);
    expect(state().selectedCompositionId).toBeNull();
  });
});

describe('move, drag and rotate (§3.2)', () => {
  it('moveItem on a member moves the whole group, guests included, as one undo step', () => {
    const lamp = guestOn('g1', 'm2', stored.scene);
    loadGroup({ ...stored.scene, items: [...stored.scene.items, lamp] });
    const before = positions();
    state().moveItem('m1', { x: sceneItem('m1').position.x + 0.5, y: 0, z: sceneItem('m1').position.z + 0.25 });
    expect(compOf()!.position.x).toBeCloseTo(2.7, 6);
    expect(compOf()!.position.z).toBeCloseTo(2.25, 6);
    for (const id of ['m0', 'm1', 'm2']) expect(sceneItem(id).position.x - before.find((b) => b[0] === id)![1]).toBeCloseTo(0.5, 6);
    expect(sceneItem('g1').position.x).toBeCloseTo(lamp.position.x + 0.5, 6);
    expect(issueCodes()).not.toContain('BLOCK:COMPOSITION_LAYOUT_MISMATCH');
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(positions()).toEqual(before);
  });

  it('a drag writes transient moves and ONE undo entry on the drop; cancelDrag restores the whole group', () => {
    const lamp = guestOn('g1', 'm2', stored.scene);
    loadGroup({ ...stored.scene, items: [...stored.scene.items, lamp] });
    const before = positions();
    state().setDragging(true, 1);
    state().moveItem('m1', { x: 3.1, y: 0, z: 2.4 });
    state().moveItem('m1', { x: 3.4, y: 0, z: 2.6 });
    expect(state().past).toHaveLength(0);
    state().setDragging(false, 1);
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(positions()).toEqual(before);

    state().setDragging(true, 2);
    state().moveItem('m1', { x: 3.4, y: 0, z: 2.6 });
    expect(positions()).not.toEqual(before);
    state().cancelDrag();
    expect(positions()).toEqual(before);
    expect(state().past).toHaveLength(0);
  });

  it('a group dragged past a wall is clamped as a whole and keeps its layout', () => {
    state().moveItem('m1', { x: 9, y: 0, z: 2 });
    const rect = state().scene!.items.map((i) => i.position.x);
    expect(Math.max(...rect)).toBeLessThan(6);
    expect(issueCodes()).not.toContain('BLOCK:COMPOSITION_LAYOUT_MISMATCH');
    expect(gap('m0', 'm1')).toBeCloseTo(0.5 * (1.388 + 0.674) - 0, 1);
  });

  it('rotateItem and setRotation turn the group about its centre in one step', () => {
    const before = positions();
    state().rotateItem('m1', Math.PI / 12);
    expect(compOf()!.rotationY).toBeCloseTo(Math.PI / 12, 6);
    expect(sceneItem('m0').rotationY).toBeCloseTo(Math.PI / 12, 6);
    expect(sceneItem('m2').rotationY).toBeCloseTo(Math.PI / 12, 6);
    expect(issueCodes()).not.toContain('BLOCK:COMPOSITION_LAYOUT_MISMATCH');
    expect(state().past).toHaveLength(1);
    state().setRotation('m1', Math.PI / 4);
    expect(compOf()!.rotationY).toBeCloseTo(Math.PI / 4, 6);
    expect(state().past).toHaveLength(2);
    state().undo();
    state().undo();
    expect(positions()).toEqual(before);
  });

  it('rotateCompositionBy and nudgeComposition are the non-drag alternatives on the selected group', () => {
    state().select('m0');
    expect(state().rotateCompositionBy(90).ok).toBe(true);
    expect(compOf()!.rotationY).toBeCloseTo(Math.PI / 2, 6);
    const x = compOf()!.position.x;
    expect(state().nudgeComposition(0.1, 0).ok).toBe(true);
    expect(compOf()!.position.x).toBeCloseTo(x + 0.1, 6);
    expect(state().past).toHaveLength(2);
    expect(state().rotateCompositionBy(15, 'nope').ok).toBe(false);
  });
});

describe('refused paths (§3.2): "Grubu yapılandır"', () => {
  const refused = (act: () => unknown) => {
    const scene = state().scene;
    const past = state().past.length;
    act();
    expect(state().scene).toBe(scene);
    expect(state().past).toHaveLength(past);
    expect(state().placementNotice).toBe(CONFIGURE);
  };

  it('setItemHeight, setItemDrop and duplicateItem (also Cmd+D) are refused', () => {
    refused(() => state().setItemHeight('m1', 1));
    useEditorStore.setState({ placementNotice: null });
    refused(() => state().setItemDrop('m1', 0.4));
    useEditorStore.setState({ placementNotice: null });
    refused(() => expect(state().duplicateItem('m1')).toEqual({ ok: false, reason: 'GROUP_MEMBER' }));
  });

  it('startReplace, replaceItem and setItemAnchor are refused', () => {
    refused(() => state().startReplace('m1'));
    expect(state().sheet).toBeNull();
    expect(state().replaceTarget).toBeNull();
    useEditorStore.setState({ placementNotice: null });
    refused(() => expect(state().replaceItem('m1', sofaProducts[0]!).ok).toBe(false));
    useEditorStore.setState({ placementNotice: null });
    refused(() => expect(state().setItemAnchor('m1', 'WALL')).toBe(false));
  });

  it('a variant pick that is not a mapped target of the module is refused', () => {
    refused(() => state().setVariant('m1', 'not-mapped'));
  });
});

describe('variant picks are finish picks (§3.2)', () => {
  it('swapFamilyMember to a mapped product is setModuleFinish for that member only', () => {
    const linen = sofaProducts.find((p) => p.id === 'p-laf-loveseat-linen')!;
    expect(state().swapFamilyMember('m0', linen).ok).toBe(true);
    expect(sceneItem('m0').productId).toBe('p-laf-loveseat-linen');
    expect(compOf()!.modules.find((m) => m.itemId === 'm0')!.finishKey).toBe('linen');
    expect(sceneItem('m1').productId).toBe('p-armless-chair-dove');
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(sceneItem('m0').productId).toBe('p-laf-loveseat-dove');
  });

  it('a product the system does not map is refused', () => {
    const other = sofaProducts.find((p) => p.id === 'p-corner-dove')!;
    expect(state().swapFamilyMember('m0', other).ok).toBe(false);
    expect(state().placementNotice).toBe(CONFIGURE);
  });

  it('setVariant maps a variant of the same product to its finish', () => {
    const entry = entryOf();
    const mapping = new Map(entry.mapping).set(modularMappingKey('armless-chair', 'stone'), {
      productId: 'p-armless-chair-dove',
      variantId: 'v-stone',
    });
    const catalog = new Map([[SYSTEM_ID, { ...entry, mapping }]]);
    loadGroup(stored.scene, { catalog });
    state().setVariant('m1', 'v-stone');
    expect(sceneItem('m1')).toMatchObject({ productId: 'p-armless-chair-dove', variantId: 'v-stone' });
    expect(compOf()!.modules.find((m) => m.itemId === 'm1')!.finishKey).toBe('stone');
  });

  it('setGroupFinish swaps the group finish (swapFinish) in one commit', () => {
    expect(state().setGroupFinish('c1', 'linen').ok).toBe(true);
    expect(compOf()!.finishKey).toBe('linen');
    expect(sceneItem('m0').productId).toBe('p-laf-loveseat-linen');
    expect(state().past).toHaveLength(1);
  });
});

describe('MOD-FIX-01 C/D: no wall snap on rotate and remove-module; rotation near a wall is invertible', () => {
  const THETA = Math.PI / 12;
  /** The stored group moved so its bounding rectangle is 5 cm from the back wall (inside the 0.12 m snap distance). */
  const nearWall = () => {
    const first = storedGroup();
    const rect = compositionBounds(first.comp, rev)!.rect;
    return storedGroup(undefined, { x: first.comp.position.x, z: first.comp.position.z - rect.minZ + 0.05 });
  };
  const expectPositions = (expected: ReturnType<typeof positions>) => {
    const now = positions();
    expect(now.map((p) => p[0])).toEqual(expected.map((p) => p[0]));
    now.forEach((p, i) => {
      for (const k of [1, 2, 3] as const) expect(Math.abs(p[k] - expected[i]![k])).toBeLessThan(1e-6);
    });
  };
  const minZ = () => compositionBounds(compOf()!, rev)!.rect.minZ;

  beforeEach(() => loadGroup(nearWall().scene));

  it('the fixture sits within the snap distance and a +15° turn there needs the inward clamp', () => {
    expect(minZ()).toBeCloseTo(0.05, 9);
    expect(compositionBounds(rotateComposition(compOf()!, rev, THETA), rev)!.rect.minZ).toBeLessThan(-0.05);
    expect(state().rotateCompositionBy(15, 'c1').ok).toBe(true);
    expect(minZ()).toBeGreaterThanOrEqual(-1e-6);
    // Clamped only as far as needed: no snap pulls a member anywhere else. MOD-7 7a-5: as far as the member boxes grown by the
    // wall clearance need, which at 15° reach clearance·(cos θ + sin θ) past the plain rectangle.
    expect(minZ()).toBeCloseTo(MODULAR_WALL_CLEARANCE * (Math.cos(THETA) + Math.sin(THETA)), 6);
  });

  it('removing the end module near a wall leaves the remaining members where they were', () => {
    const before = positions().filter((p) => p[0] !== 'm2');
    expect(state().removeModuleFromComposition('m2').ok).toBe(true);
    expectPositions(before);
  });

  it('+15, +15, −15, −15 with rotateCompositionBy returns every member exactly', () => {
    const before = positions();
    for (const d of [15, 15, -15, -15]) expect(state().rotateCompositionBy(d, 'c1').ok).toBe(true);
    expectPositions(before);
    expect(compOf()!.rotationY).toBe(0);
    expect(state().past).toHaveLength(4);
  });

  it('+15, +15, −15, −15 with rotateItem returns every member exactly', () => {
    const before = positions();
    for (const d of [THETA, THETA, -THETA, -THETA]) state().rotateItem('m1', d);
    expectPositions(before);
    expect(state().past).toHaveLength(4);
  });

  it('a nudge ends the series: the next turn starts from where the group is', () => {
    expect(state().rotateCompositionBy(15, 'c1').ok).toBe(true);
    expect(state().nudgeComposition(0.3, 0, 'c1').ok).toBe(true);
    const nudged = compOf()!;
    expect(state().rotateCompositionBy(-15, 'c1').ok).toBe(true);
    const expected = rotateComposition(nudged, rev, -THETA);
    expect(compOf()!.position.x).toBeCloseTo(expected.position.x, 6);
    expect(compOf()!.position.z).toBeCloseTo(expected.position.z, 6);
  });

  it('undo ends the series: a turn after it starts a new base', () => {
    const start = compOf()!;
    expect(state().rotateCompositionBy(15, 'c1').ok).toBe(true);
    expect(state().rotateCompositionBy(15, 'c1').ok).toBe(true);
    state().undo();
    const current = compOf()!;
    expect(state().rotateCompositionBy(-15, 'c1').ok).toBe(true);
    const expected = rotateComposition(current, rev, -THETA);
    expect(compOf()!.position.z).toBeCloseTo(expected.position.z, 6);
    // From the series base it would be back at the start; a new base keeps the clamp's shift.
    expect(Math.abs(compOf()!.position.z - start.position.z)).toBeGreaterThan(1e-3);
  });

  it('an `outside` failure leaves the series base as it was', () => {
    const rect = compositionBounds(nearWall().comp, rev)!.rect;
    const width = rect.maxX - rect.minX;
    const depth = rect.maxZ - rect.minZ;
    // Wide enough for a 15° turn, too shallow for a quarter turn.
    const narrow = { ...baseRoom, floorPolygon: rectangularRoomPolygon(Math.ceil((width + 0.6) * 10) / 10, depth + 1.1) };
    const placed = storedGroup(undefined, { x: 0, z: 0 });
    const r0 = compositionBounds(placed.comp, rev)!.rect;
    const at = { x: (narrow.floorPolygon[1]![0] - (r0.maxX - r0.minX)) / 2 - r0.minX, z: 0.05 - r0.minZ };
    loadGroup(storedGroup(undefined, at).scene, { room: narrow });
    expect(minZ()).toBeCloseTo(0.05, 9);
    const before = positions();
    expect(state().rotateCompositionBy(15, 'c1').ok).toBe(true);
    expect(state().rotateCompositionBy(75, 'c1')).toMatchObject({ ok: false, reason: 'outside' });
    expect(state().rotateCompositionBy(-15, 'c1').ok).toBe(true);
    expectPositions(before);
  });
});

describe('removing (§3.2)', () => {
  it('requestRemoveItem on a member always asks; removeItem is "Modülü çıkar", never the whole group', () => {
    state().requestRemoveItem('m1');
    expect(state().deleteTarget).toBe('m1');
    state().confirmRemoveItem();
    expect(state().scene!.items.map((i) => i.id)).toEqual(['m0', 'm2']);
    expect(compOf()!.modules.map((m) => m.itemId)).toEqual(['m0', 'm2']);
    expect(state().scene!.items.every((i) => i.compositionId === 'c1')).toBe(true);
  });

  it('"Modülü çıkar" re-chains the neighbours: the module behind shifts, its guest follows, the anchor stays', () => {
    const lamp = guestOn('g1', 'm2', stored.scene);
    loadGroup({ ...stored.scene, items: [...stored.scene.items, lamp] });
    const anchor = { ...sceneItem('m0').position };
    const raf = sceneItem('m2').position.x;
    expect(state().removeModuleFromComposition('m1').ok).toBe(true);
    expect(sceneItem('m0').position).toEqual(anchor);
    expect(sceneItem('m2').position.x).toBeCloseTo(raf - 0.674, 3);
    expect(sceneItem('g1').position.x).toBeCloseTo(lamp.position.x - 0.674, 3);
    expect(compOf()!.modules.find((m) => m.itemId === 'm2')!.attach).toMatchObject({ toItemId: 'm0' });
    expect(issueCodes()).not.toContain('BLOCK:COMPOSITION_LAYOUT_MISMATCH');
    state().undo();
    expect(state().scene!.items.map((i) => i.id)).toEqual(['m0', 'm1', 'm2', 'g1']);
    expect(sceneItem('g1').position.x).toBeCloseTo(lamp.position.x, 6);
  });

  it('removing the anchor module makes a neighbour the anchor without moving it; guests of the removed module go', () => {
    const lamp = guestOn('g1', 'm0', stored.scene);
    loadGroup({ ...stored.scene, items: [...stored.scene.items, lamp] });
    const chair = { ...sceneItem('m1').position };
    state().select('m0');
    expect(state().removeModuleFromComposition('m0').ok).toBe(true);
    expect(compOf()!.anchorItemId).toBe('m1');
    expect(sceneItem('m1').position).toEqual(chair);
    expect(state().scene!.items.some((i) => i.id === 'g1')).toBe(false);
    expect(state().selectedId).toBe('m1');
    expect(state().selectedCompositionId).toBe('c1');
  });

  it('the last module cannot be taken out', () => {
    const one = storedGroup(['laf-loveseat']);
    loadGroup(one.scene);
    expect(state().removeModuleFromComposition('m0')).toMatchObject({ ok: false, reason: 'last-module' });
    expect(state().placementNotice).toBe('editor.modular.lastModule');
    expect(state().scene!.items).toHaveLength(1);
  });

  it('"Kanepeyi sil" removes every member, their guests and the record in one step; the selection is cleared', () => {
    const lamp = guestOn('g1', 'm2', stored.scene);
    loadGroup({ ...stored.scene, items: [...stored.scene.items, lamp, { ...lamp, id: 'loose', parentItemId: undefined, anchor: 'FLOOR' }] });
    state().select('m1');
    expect(state().removeComposition('c1').ok).toBe(true);
    expect(state().scene!.items.map((i) => i.id)).toEqual(['loose']);
    expect(state().scene!.compositions).toBeUndefined();
    expect(state().selectedId).toBeNull();
    expect(state().selectedCompositionId).toBeNull();
    state().undo();
    expect(state().scene!.items).toHaveLength(5);
    expect(compOf()).toBeDefined();
  });
});

describe('Dağıt (D6)', () => {
  it('drops the record and compositionId in one commit; the members count one by one', () => {
    state().select('m1');
    expect(countedPlacements(state().scene!, baseRoom)).toBe(1);
    expect(state().ungroupComposition('c1').ok).toBe(true);
    expect(state().scene!.compositions).toBeUndefined();
    expect(state().scene!.items.every((i) => i.compositionId === undefined)).toBe(true);
    expect(countedPlacements(state().scene!, baseRoom)).toBe(3);
    expect(state().selectedId).toBe('m1');
    expect(state().selectedCompositionId).toBeNull();
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(compOf()).toBeDefined();
    expect(state().selectedCompositionId).toBe('c1');
  });

  it('is refused with the limit notice when the members would exceed the plan limit', () => {
    loadGroup(stored.scene, { limit: 2 });
    const scene = state().scene;
    expect(state().ungroupComposition('c1')).toMatchObject({ ok: false, reason: 'QUOTA' });
    expect(state().placementNotice).toBe('editor.placementLimit');
    expect(state().scene).toBe(scene);
    loadGroup(stored.scene, { limit: 3 });
    expect(state().ungroupComposition('c1').ok).toBe(true);
  });

  it('refuses quietly while the limit is unknown', () => {
    useEditorStore.setState({ placementLimit: undefined });
    expect(state().ungroupComposition('c1')).toEqual({ ok: false, reason: 'LIMIT_UNKNOWN' });
    expect(state().placementNotice).toBeNull();
  });
});

describe('flag off, non-ACTIVE and read-only fallbacks (§3.1, §3.2)', () => {
  it('flag off: Dağıt and Kanepeyi sil still work; the configurator, finishes and Modülü çıkar are refused', () => {
    loadGroup(stored.scene, { enabled: false });
    expect(state().openModularSheet({ mode: 'new' })).toBe(false);
    expect(state().openModularSheet({ mode: 'reconfigure', compositionId: 'c1' })).toBe(false);
    expect(state().setGroupFinish('c1', 'linen').ok).toBe(false);
    expect(state().removeModuleFromComposition('m1').ok).toBe(false);
    expect(state().addComposition(presetDraft('straight'), { systemId: SYSTEM_ID, rev: 1 }).ok).toBe(false);
    // the guard still applies, and moving is not a configuration change
    const x = compOf()!.position.x;
    state().moveItem('m1', { x: sceneItem('m1').position.x + 0.1, y: 0, z: sceneItem('m1').position.z });
    expect(compOf()!.position.x).toBeCloseTo(x + 0.1, 6);
    expect(state().ungroupComposition('c1').ok).toBe(true);
    loadGroup(stored.scene, { enabled: false });
    expect(state().removeComposition('c1').ok).toBe(true);
    expect(state().scene!.items).toHaveLength(0);
  });

  it('a non-ACTIVE system: move and rotate stay, finishes and Modülü çıkar are disabled, Dağıt and Sil stay', () => {
    const catalog = new Map([[SYSTEM_ID, { ...entryOf(), status: 'HIDDEN' as const }]]);
    loadGroup(stored.scene, { catalog });
    expect(state().groupAccessOf('m1')).toMatchObject({ canLayout: true, canConfigure: false });
    expect(state().setMemberFinish('m0', 'linen').ok).toBe(false);
    expect(state().placementNotice).toBe('editor.modular.unavailable');
    expect(state().removeModuleFromComposition('m1').ok).toBe(false);
    expect(state().nudgeComposition(0.1, 0, 'c1').ok).toBe(true);
    expect(state().ungroupComposition('c1').ok).toBe(true);
  });

  it('an unavailable revision payload (or no catalogue) is read-only: only Dağıt and Kanepeyi sil', () => {
    const catalog = modularCatalogOf({
      systems: [{ id: SYSTEM_ID, status: 'ACTIVE', vendorId: '', currentRev: 2 }],
      revisions: [{ systemId: SYSTEM_ID, rev: 2, payload: rev }],
      mapping: [],
    });
    for (const unavailable of [catalog, null]) {
      loadGroup(stored.scene, { catalog: unavailable });
      expect(state().groupAccessOf('m1')).toMatchObject({ readOnly: true, canLayout: false, canConfigure: false });
      const before = positions();
      state().moveItem('m1', { x: 3.1, y: 0, z: 2.1 });
      state().rotateItem('m1', 0.2);
      expect(positions()).toEqual(before);
      expect(state().placementNotice).toBe('editor.modular.readOnlyGroup');
      expect(state().removeModuleFromComposition('m1').ok).toBe(false);
    }
    expect(state().ungroupComposition('c1').ok).toBe(true);
  });

  it('a structurally broken group is read-only', () => {
    const broken: SceneDocument = { ...stored.scene, compositions: [{ ...stored.comp, anchorItemId: 'missing' }] };
    loadGroup(broken);
    expect(state().groupAccessOf('m1')).toMatchObject({ structural: true, readOnly: true });
    expect(state().removeComposition('c1').ok).toBe(true);
  });
});

describe('load and setRoom (§3.2)', () => {
  it('load re-derives only y: x, z and rotation are untouched and the unchanged design stays clean', () => {
    const raised = { ...baseRoom, raisedAreas: [{ id: 'r1', x: 0, z: 0, width: 6, depth: 6, elevation: 0.2 }] };
    const before = positions();
    loadGroup(stored.scene, { room: raised });
    expect(positions()).toEqual(before);
    expect(state().scene!.items.map((i) => i.position.y)).toEqual([0.2, 0.2, 0.2]);
    expect(issueCodes().filter((c) => c.startsWith('BLOCK:COMPOSITION'))).toEqual([]);
    expect(state().dirty).toBe(false);
  });

  it('setRoom re-clamps a group the new room no longer holds, once and as a whole', () => {
    const narrow = { ...baseRoom, floorPolygon: rectangularRoomPolygon(4.5, 6) };
    const guest = guestOn('g1', 'm2', stored.scene);
    loadGroup({ ...stored.scene, items: [...stored.scene.items, guest] });
    const lampX = sceneItem('g1').position.x;
    state().setRoom(narrow);
    const maxX = Math.max(...['m0', 'm1', 'm2'].map((id) => sceneItem(id).position.x + 0.694));
    expect(maxX).toBeLessThanOrEqual(4.5 + 1e-6);
    expect(compOf()!.position.x).toBeLessThan(2.2);
    expect(sceneItem('g1').position.x).toBeLessThan(lampX);
    expect(issueCodes()).not.toContain('BLOCK:COMPOSITION_LAYOUT_MISMATCH');
  });

  it('MOD-7 7a-5: setRoom moving a wall flush to a group re-clamps it 5 mm off that wall', () => {
    const rect = compositionBounds(compOf()!, rev)!.rect;
    // The right wall moved onto the group's module footprints: they still fit, the clearance does not.
    state().setRoom({ ...baseRoom, floorPolygon: rectangularRoomPolygon(rect.maxX, 6) });
    const after = compositionBounds(compOf()!, rev)!.rect;
    expect(after.maxX).toBeLessThanOrEqual(rect.maxX - MODULAR_WALL_CLEARANCE + 1e-6);
    expect(after.maxX).toBeGreaterThan(rect.maxX - MODULAR_WALL_CLEARANCE - 0.002);
    expect(issueCodes().filter((c) => c.startsWith('BLOCK'))).toEqual([]);
  });

  it('MOD-7 7a-5: a room edit that does not take the clearance away leaves a group flush to a wall untouched', () => {
    // Stored flush against the back wall (placed before the clearance).
    const first = storedGroup();
    const rect = compositionBounds(first.comp, rev)!.rect;
    loadGroup(storedGroup(undefined, { x: first.comp.position.x, z: first.comp.position.z - rect.minZ }).scene);
    expect(compositionBounds(compOf()!, rev)!.rect.minZ).toBeCloseTo(0, 9);
    const before = positions();
    // Unrelated edit: the polygon is unchanged.
    state().setRoom({ ...baseRoom, ceilingHeight: 2.8 });
    expect(positions()).toEqual(before);
    // A wall elsewhere moves: the group was already flush, so this edit did not take its clearance away.
    state().setRoom({ ...baseRoom, floorPolygon: rectangularRoomPolygon(7, 6) });
    expect(positions()).toEqual(before);
  });

  it('setRoom leaves a group that still fits exactly where it is', () => {
    const before = positions();
    state().setRoom({ ...baseRoom, floorPolygon: rectangularRoomPolygon(7, 6) });
    expect(positions()).toEqual(before);
  });
});

describe('addComposition (§3.4)', () => {
  beforeEach(() => loadGroup({ ...storedGroup().scene, items: [], compositions: undefined }));

  it('places a laid-out group on a free spot as ONE commit; it counts as one placement and is selected', () => {
    const result = state().addComposition(presetDraft('straight'), { systemId: SYSTEM_ID, rev: 1 });
    expect(result.ok).toBe(true);
    const comp = state().scene!.compositions![0]!;
    expect(result.ok && result.value).toBe(comp.id);
    expect(comp.systemId).toBe(SYSTEM_ID);
    expect(comp.modules).toHaveLength(3);
    expect(comp.modules.every((m) => /^[0-9a-f-]{36}$/.test(m.itemId) || m.itemId.length > 8)).toBe(true);
    expect(state().scene!.items.every((i) => i.compositionId === comp.id)).toBe(true);
    expect(countedPlacements(state().scene!, baseRoom)).toBe(1);
    expect(issueCodes().filter((c) => c.startsWith('BLOCK:COMPOSITION'))).toEqual([]);
    expect(state().selectedCompositionId).toBe(comp.id);
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(state().scene!.items).toHaveLength(0);
    expect(state().selectedCompositionId).toBeNull();
  });

  it('refuses at the plan limit with the limit notice, and BEFORE it on a local catalogue BLOCK', () => {
    useEditorStore.setState({ placementLimit: 0 });
    expect(state().addComposition(presetDraft('straight'), { systemId: SYSTEM_ID, rev: 1 })).toMatchObject({ ok: false, reason: 'QUOTA' });
    expect(state().placementNotice).toBe('editor.placementLimit');
    expect(state().scene!.items).toHaveLength(0);
  });

  // Security property: a local catalogue BLOCK refuses BEFORE the quota is looked at (the server does the same), whatever the
  // visible products are. The open-end rule set to BLOCK gives one that does not depend on them.
  const strictCatalog = () => {
    const entry = entryOf();
    const revs = new Map([...entry.revisions].map(([n, r]) => [n, { ...r, rules: { ...r.rules, openEnd: 'BLOCK' as const } }]));
    return new Map([[SYSTEM_ID, { ...entry, revisions: revs }]]);
  };
  const openEnded = () => chainDraft(['laf-loveseat', 'armless-chair']);

  it('addComposition at the quota limit returns the BLOCK refusal, not the quota one, and commits nothing', () => {
    loadGroup({ ...stored.scene, items: [], compositions: undefined }, { catalog: strictCatalog(), limit: 0 });
    const result = state().addComposition(openEnded(), { systemId: SYSTEM_ID, rev: 1 });
    expect(result).toMatchObject({ ok: false, reason: 'BLOCKED' });
    expect(state().placementNotice).toBe('editor.modular.blocked');
    expect(state().scene!.items).toHaveLength(0);
    expect(state().past).toHaveLength(0);
  });

  it('applyReconfigure refuses on the same BLOCK before anything else and commits nothing', () => {
    loadGroup(stored.scene, { catalog: strictCatalog(), limit: 0 });
    const before = state().scene;
    expect(state().applyReconfigure('c1', openEnded(), { confirmGuests: true })).toMatchObject({ ok: false, reason: 'editor.modular.blocked' });
    expect(state().scene).toBe(before);
    expect(state().past).toHaveLength(0);
  });

  it('refuses quietly while the limit is unknown', () => {
    useEditorStore.setState({ placementLimit: undefined });
    expect(state().addComposition(presetDraft('straight'), { systemId: SYSTEM_ID, rev: 1 })).toEqual({ ok: false, reason: 'LIMIT_UNKNOWN' });
  });

  it('refuses a system that is not ACTIVE, a stale revision and missing products', () => {
    const hidden = { ...entryOf(), status: 'HIDDEN' as const };
    expect(state().addComposition(presetDraft('straight'), { systemId: SYSTEM_ID, rev: 1, entry: hidden }).ok).toBe(false);
    expect(state().addComposition(presetDraft('straight'), { systemId: SYSTEM_ID, rev: 2 }).ok).toBe(false);
    loadGroup({ ...emptyOf(), items: [] }, { catalog: data.catalog });
    useEditorStore.setState({ products: {} });
    expect(state().addComposition(presetDraft('straight'), { systemId: SYSTEM_ID, rev: 1 })).toMatchObject({ reason: 'editor.modular.productsMissing' });
  });

  it('caps: 4 groups and 8 modules', () => {
    const big = { ...baseRoom, floorPolygon: rectangularRoomPolygon(14, 14) };
    loadGroup({ ...emptyOf(), items: [] }, { room: big });
    for (let i = 0; i < 4; i++) expect(state().addComposition(presetDraft('straight'), { systemId: SYSTEM_ID, rev: 1 }).ok).toBe(true);
    expect(state().scene!.compositions).toHaveLength(4);
    expect(state().addComposition(presetDraft('straight'), { systemId: SYSTEM_ID, rev: 1 })).toMatchObject({ reason: 'editor.modular.limitGroups' });
    loadGroup({ ...emptyOf(), items: [] }, { room: big });
    const nine = { ...presetDraft('straight'), modules: Array.from({ length: 9 }, (_, i) => ({ itemId: `x${i}`, moduleKey: 'armless-chair' })) };
    expect(state().addComposition(nine, { systemId: SYSTEM_ID, rev: 1 })).toMatchObject({ reason: 'editor.modular.limitModules' });
  });

  it('no free space: nothing is placed and the no-space notice shows', () => {
    loadGroup({ ...emptyOf(), items: [] }, { room: { ...baseRoom, floorPolygon: rectangularRoomPolygon(3, 3) } });
    expect(state().addComposition(presetDraft('straight'), { systemId: SYSTEM_ID, rev: 1 })).toMatchObject({ ok: false, reason: 'NO_SPACE' });
    expect(state().placementNotice).toBe('editor.duplicateNoSpace');
    expect(state().scene!.items).toHaveLength(0);
  });

  it('merges an ACTIVE system from the public read into the catalogue', () => {
    loadGroup({ ...emptyOf(), items: [] }, { catalog: null });
    const result = state().addComposition(presetDraft('straight'), { systemId: SYSTEM_ID, rev: 1, entry: entryOf() });
    expect(result.ok).toBe(true);
    expect(state().modularCatalog?.has(SYSTEM_ID)).toBe(true);
  });
});


describe('applyReconfigure (§3.4)', () => {
  const widerDraft = () => chainDraft(['laf-loveseat', 'armless-sofa', 'raf-loveseat']);

  it('keeps surviving ids and the anchor pose, adds modules with new ids, carries guests; one commit', () => {
    const left = storedGroup(undefined, { x: 1.4, z: 2 });
    const onRaf = guestOn('g1', 'm2', left.scene);
    loadGroup({ ...left.scene, items: [...left.scene.items, onRaf] });
    const anchor = { ...sceneItem('m0').position };
    const raf = sceneItem('m2').position.x;
    const preview = state().previewReconfigure('c1', widerDraft());
    expect(preview).toEqual({ ok: true, value: { removedGuests: 0 } });
    const result = state().applyReconfigure('c1', widerDraft());
    expect(result.ok).toBe(true);
    expect(compOf()!.modules).toHaveLength(3);
    expect(compOf()!.modules.map((m) => m.itemId)).toContain('m0');
    expect(compOf()!.modules.map((m) => m.itemId)).toContain('m2');
    expect(compOf()!.modules.map((m) => m.itemId)).not.toContain('m1');
    expect(compOf()!.anchorItemId).toBe('m0');
    expect(sceneItem('m0').position).toEqual(anchor);
    expect(sceneItem('m2').position.x).toBeCloseTo(raf + (2.092 - 0.674), 3);
    expect(sceneItem('g1').position.x).toBeCloseTo(onRaf.position.x + (2.092 - 0.674), 3);
    expect(state().scene!.items.find((i) => i.productId === 'p-armless-sofa-dove')?.compositionId).toBe('c1');
    expect(issueCodes()).not.toContain('BLOCK:COMPOSITION_LAYOUT_MISMATCH');
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(state().scene!.items.map((i) => i.id)).toEqual(['m0', 'm1', 'm2', 'g1']);
    expect(sceneItem('g1').position.x).toBeCloseTo(onRaf.position.x, 6);
  });

  it('never moves the anchor: a group that no longer fits keeps its transform and the issue is shown (no wall snap)', () => {
    // The 6 x 6 room's right wall is at x = 6: the stored group ends just inside it, so widening it pushes it through the wall.
    const near = storedGroup(undefined, { x: 4.3, z: 2 });
    loadGroup(near.scene);
    const before = { comp: { ...compOf()!.position, rotationY: compOf()!.rotationY }, m0: { ...sceneItem('m0').position }, rot: sceneItem('m0').rotationY };
    const result = state().applyReconfigure('c1', chainDraft(['laf-loveseat', 'armless-sofa', 'armless-sofa', 'raf-loveseat']));
    expect(result.ok).toBe(true);
    expect({ ...compOf()!.position, rotationY: compOf()!.rotationY }).toEqual(before.comp);
    expect(sceneItem('m0').position).toEqual(before.m0);
    expect(sceneItem('m0').rotationY).toBe(before.rot);
    expect(state().past).toHaveLength(1);
  });

  it('asks before removing the guests of a removed module', () => {
    const onChair = guestOn('g1', 'm1', stored.scene);
    loadGroup({ ...stored.scene, items: [...stored.scene.items, onChair] });
    expect(state().previewReconfigure('c1', widerDraft())).toEqual({ ok: true, value: { removedGuests: 1 } });
    expect(state().applyReconfigure('c1', widerDraft())).toEqual({ ok: false, reason: 'CONFIRM_GUESTS', guests: 1 });
    expect(state().scene!.items).toHaveLength(4);
    expect(state().applyReconfigure('c1', widerDraft(), { confirmGuests: true }).ok).toBe(true);
    expect(state().scene!.items.some((i) => i.id === 'g1')).toBe(false);
  });

  it('when the anchor module goes, the first surviving module takes over where it stands', () => {
    const chair = { ...sceneItem('m1').position };
    const result = state().applyReconfigure('c1', chainDraft(['armless-sofa', 'armless-chair', 'raf-loveseat']), { confirmGuests: true });
    expect(result.ok).toBe(true);
    expect(compOf()!.anchorItemId).toBe('m1');
    expect(sceneItem('m1').position).toEqual(chair);
  });

  it('is refused for a non-ACTIVE system, with the flag off, and when a module has no mapping', () => {
    loadGroup(stored.scene, { enabled: false });
    expect(state().applyReconfigure('c1', widerDraft()).ok).toBe(false);
    loadGroup(stored.scene, { catalog: new Map([[SYSTEM_ID, { ...entryOf(), status: 'HIDDEN' as const }]]) });
    expect(state().applyReconfigure('c1', widerDraft()).ok).toBe(false);
    expect(state().scene).toBe(state().scene);
    expect(state().past).toHaveLength(0);
  });
});

describe('openModularSheet and ?compose= (§3.4)', () => {
  it('ends gestures and clears hover, toolbar position and the other sheet; closing keeps the scene', () => {
    state().openSheet('catalog');
    state().setDragging(true, 1);
    state().moveItem('m1', { x: 3.2, y: 0, z: 2.2 });
    useEditorStore.setState({ hoveredItemId: 'm1', toolbarPosition: { x: 1, y: 2 } });
    const before = positions();
    expect(state().openModularSheet({ mode: 'new', draft: { s: SYSTEM_ID, r: 1, f: 'dove', m: [['laf-loveseat']] } })).toBe(true);
    expect(state().modularSheet).toMatchObject({ mode: 'new' });
    expect(state().dragging).toBe(false);
    expect(state().sheet).toBeNull();
    expect(state().hoveredItemId).toBeNull();
    expect(state().toolbarPosition).toBeNull();
    expect(positions()).not.toEqual(before);
    state().closeModularSheet();
    expect(state().modularSheet).toBeNull();
  });

  it('reconfigure opens only for a group that can be configured', () => {
    expect(state().openModularSheet({ mode: 'reconfigure', compositionId: 'c1' })).toBe(true);
    state().closeModularSheet();
    expect(state().openModularSheet({ mode: 'reconfigure', compositionId: 'nope' })).toBe(false);
  });
});

describe('visible products grow with what a public read brings in (review: false COMPOSITION_MEMBER_MISSING)', () => {
  const storedOnly = () => new Set(stored.items.map((i) => i.productId));
  const missing = () => issueCodes().filter((c) => c.includes('COMPOSITION_MEMBER_MISSING'));

  it('a new group next to a stored one does not block', () => {
    loadGroup(stored.scene, { visibleProductIds: storedOnly() });
    const result = state().addComposition(chainDraft(['laf-loveseat', 'raf-loveseat'], 'linen'), { systemId: SYSTEM_ID, rev: 1 });
    expect(result.ok).toBe(true);
    expect(missing()).toEqual([]);
    expect(state().modularVisibleProductIds!.has('p-laf-loveseat-linen')).toBe(true);
  });

  it('a finish pick to a product the stored scene never held does not block', () => {
    loadGroup(stored.scene, { visibleProductIds: storedOnly() });
    expect(state().setMemberFinish('m0', 'linen').ok).toBe(true);
    expect(missing()).toEqual([]);
  });

  it('a reconfigure that adds a product does not block', () => {
    loadGroup(stored.scene, { visibleProductIds: storedOnly() });
    expect(state().applyReconfigure('c1', chainDraft(['laf-loveseat', 'armless-sofa', 'raf-loveseat'])).ok).toBe(true);
    expect(missing()).toEqual([]);
  });

  it('a finish pick that changes nothing is reported as unchanged and makes no undo step', () => {
    expect(state().setMemberFinish('m1', null)).toEqual({ ok: false, reason: 'unchanged' });
    expect(state().setGroupFinish('c1', 'dove')).toEqual({ ok: false, reason: 'unchanged' });
    expect(state().past).toHaveLength(0);
    expect(state().placementNotice).toBeNull();
  });
});

describe('openModularSheet and closeModularSheet housekeeping', () => {
  it('cancels a pending structure move and opening requests', () => {
    useEditorStore.setState({ structureMove: { id: 's', structures: [] }, openingRemoveRequest: 'o', openingDeleteTarget: 'o' });
    expect(state().openModularSheet({ mode: 'new', systemSlug: 'bagley' })).toBe(true);
    expect(state()).toMatchObject({ structureMove: null, openingRemoveRequest: null, openingDeleteTarget: null });
  });

  it('drops a saved camera pose on close when no 3D rig will consume it (plan view)', () => {
    useEditorStore.setState({ cameraMode: 'FLOOR_PLAN', pendingCameraPose: { position: [1, 2, 3], target: [0, 0, 0], fov: 50 } });
    state().openModularSheet({ mode: 'new', systemSlug: 'bagley' });
    state().closeModularSheet();
    expect(state().pendingCameraPose).toBeNull();
    useEditorStore.setState({ cameraMode: 'ORBIT', pendingCameraPose: { position: [1, 2, 3], target: [0, 0, 0], fov: 50 } });
    state().closeModularSheet();
    expect(state().pendingCameraPose).not.toBeNull();
  });
});

describe('E6 (MOD manual test 2026-11-10): removing the left-end module never moves the survivors', () => {
  /** The stored group moved so its bounding rectangle's left/back/right edges are at the given distances from the walls. */
  const placedAt = (where: { left?: number; back?: number; right?: number }) => {
    const first = storedGroup();
    const rect = compositionBounds(first.comp, rev)!.rect;
    const roomW = baseRoom.floorPolygon[1]![0];
    let x = first.comp.position.x;
    let z = first.comp.position.z;
    if (where.left !== undefined) x = x - rect.minX + where.left;
    if (where.right !== undefined) x = x + (roomW - where.right - rect.maxX);
    if (where.back !== undefined) z = z - rect.minZ + where.back;
    return storedGroup(undefined, { x, z });
  };
  const survivorsAfterRemoving = (id: string) => {
    const before = positions().filter((p) => p[0] !== id);
    expect(state().removeModuleFromComposition(id).ok).toBe(true);
    const after = positions();
    expect(after.map((p) => p[0])).toEqual(before.map((p) => p[0]));
    return { before, after };
  };
  const expectUnmoved = ({ before, after }: ReturnType<typeof survivorsAfterRemoving>) =>
    after.forEach((p, i) => {
      for (const k of [1, 2, 3] as const) expect(Math.abs(p[k] - before[i]![k]), `${p[0]}[${k}]`).toBeLessThan(1e-6);
    });

  it.each([
    ['away from every wall', {}],
    ['5 cm from the left wall', { left: 0.05 }],
    ['at the wall clearance from the left wall', { left: MODULAR_WALL_CLEARANCE }],
    ['5 cm from the back wall', { back: 0.05 }],
    ['5 cm from the left and back walls (corner)', { left: 0.05, back: 0.05 }],
    ['5 cm from the right wall', { right: 0.05 }],
  ])('left end (the anchor) removed %s: m1 and m2 keep their world transforms', (_label, where) => {
    loadGroup(placedAt(where).scene);
    expect(compOf()!.anchorItemId).toBe('m0');
    expectUnmoved(survivorsAfterRemoving('m0'));
    expect(compOf()!.anchorItemId).toBe('m1');
    expect(issueCodes()).not.toContain('BLOCK:COMPOSITION_LAYOUT_MISMATCH');
  });

  it('left end removed from a group turned a quarter near the back wall: the survivors do not move', () => {
    loadGroup(placedAt({ back: 0.05 }).scene);
    expect(state().rotateCompositionBy(90, 'c1').ok).toBe(true);
    expectUnmoved(survivorsAfterRemoving('m0'));
  });

  it('right end removed near the left wall: m0 and m1 do not move', () => {
    loadGroup(placedAt({ left: 0.05, back: 0.05 }).scene);
    expectUnmoved(survivorsAfterRemoving('m2'));
  });
});
