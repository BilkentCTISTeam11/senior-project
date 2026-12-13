import { beforeEach, describe, expect, it } from 'vitest';
import { ALL_SELECTED } from './ai/ai.types';
import {
  chosenProductOf, clone, fixture, itemIdOf, loadFixture, otherProductOf, proposalOf, productsById, selectionOf, slotIdOf, USER_PRODUCT_ID,
} from './ai/aiTestKit';
import { computeReplacement, useEditorStore } from './editor.store';

const store = () => useEditorStore.getState();
const sel = selectionOf;

beforeEach(() => {
  loadFixture();
  useEditorStore.setState({ readOnly: false, aiPhase: 'idle', aiPreview: null, aiPreviewValidation: null });
});

describe('applyAiProposal', () => {
  it('everything selected: ONE past entry, one undo restores the scene exactly, new items are origin AI', () => {
    const before = store().scene!;
    const result = store().applyAiProposal(proposalOf(), ALL_SELECTED);
    expect(result.ok).toBe(true);
    expect(store().past).toHaveLength(1);
    expect(store().dirty).toBe(true);
    const after = store().scene!;
    expect(after.items).toHaveLength(before.items.length + 5);
    for (const id of proposalOf().aiItemIds) expect(after.items.find((i) => i.id === id)?.origin).toBe('AI');
    expect(after.items.find((i) => i.id === 'item-user-1')?.origin).toBe('MANUAL');
    if (result.ok) {
      expect(result.value.itemIds).toHaveLength(5);
      expect(result.value.finishCount).toBeGreaterThanOrEqual(6);
    }
    store().undo();
    expect(store().scene).toEqual(before);
    expect(store().past).toHaveLength(0);
  });

  it('is accepted by the merge even when the review is partial', () => {
    expect(store().applyAiProposal(proposalOf(), sel({ removedSlots: [slotIdOf('kanepe'), slotIdOf('perde')] })).ok).toBe(true);
    expect(store().scene!.items.map((i) => i.id)).not.toContain(itemIdOf('kanepe'));
    expect(store().past).toHaveLength(1);
  });

  it('refusals leave the state untouched', () => {
    const scene = store().scene;
    const refused = (reason: string, result: unknown) => {
      expect(result).toEqual({ ok: false, reason });
      expect(store().scene).toBe(scene);
      expect(store().past).toHaveLength(0);
    };
    refused('editor.ai.blocked', store().applyAiProposal({ ...proposalOf(), designId: 'other' }, ALL_SELECTED));
    refused('editor.ai.nothingSelected', store().applyAiProposal(proposalOf(), sel({
      removedSlots: proposalOf().slots.map((s) => s.slotId), skipBaseboard: true, skipLightPreset: true,
    })));
    useEditorStore.setState({ aiPhase: 'pending' });
    refused('editor.ai.blocked', store().applyAiProposal(proposalOf(), ALL_SELECTED));
    useEditorStore.setState({ aiPhase: 'idle', readOnly: true });
    refused('editor.ai.blocked', store().applyAiProposal(proposalOf(), ALL_SELECTED));
    useEditorStore.setState({ readOnly: false });
    const missing = { ...productsById() };
    delete missing[chosenProductOf('kanepe')];
    useEditorStore.setState({ products: missing });
    refused('editor.ai.productsMissing', store().applyAiProposal(proposalOf(), ALL_SELECTED));
  });

  it('a new BLOCK is refused with no commit', () => {
    const proposal = proposalOf();
    const user = proposal.scene.items.find((i) => i.id === 'item-user-1')!;
    proposal.scene.items = proposal.scene.items.map((i) => (i.id === itemIdOf('kanepe') ? { ...i, position: { ...user.position } } : i));
    const result = store().applyAiProposal(proposal, ALL_SELECTED);
    expect(result).toEqual({ ok: false, reason: 'editor.ai.blocked' });
    expect(store().past).toHaveLength(0);
  });

  it('drift after a resume: an item the user added later stays and the merge validates', () => {
    const extra = { ...clone(fixture.request.scene.items[0]!), id: 'late-user', position: { x: 0.9, y: 0, z: 3.3 } };
    store().commit((s) => ({ ...s, items: [...s.items, extra] }));
    const pastBefore = store().past.length;
    expect(store().applyAiProposal(proposalOf(), ALL_SELECTED).ok).toBe(true);
    expect(store().scene!.items.map((i) => i.id)).toContain('late-user');
    expect(store().past).toHaveLength(pastBefore + 1);
  });
});

describe('editing lock', () => {
  const lockedFns = () => {
    const before = store().scene;
    const pastLength = store().past.length;
    const product = store().products[USER_PRODUCT_ID]!;
    store().addItem(product);
    store().moveItem('item-user-1', { x: 1, y: 0, z: 1 });
    store().setFloor('floor/oak-dark');
    store().select('item-user-1');
    store().undo();
    store().redo();
    store().openSheet('floor');
    expect(store().scene).toBe(before);
    expect(store().past).toHaveLength(pastLength);
    expect(store().selectedId).toBeNull();
    expect(store().sheet).not.toBe('floor');
  };

  it.each(['pending', 'review'] as const)('while %s the user actions are no-ops, the viewer actions still work', (phase) => {
    store().setAiPhase(phase);
    lockedFns();
    store().setCameraMode('FLOOR_PLAN');
    expect(store().cameraMode).toBe('FLOOR_PLAN');
    store().openSheet('ai');
    expect(store().sheet).toBe('ai');
    store().openSheet('cost');
    expect(store().sheet).toBe('cost');
    store().openSheet(null);
    expect(store().sheet).toBeNull();
  });

  it('openSheet(ai) lands in the unified panel, not in a separate sheet', async () => {
    const { useAiPanelStore } = await import('./ai-panel/ai-panel.store');
    useAiPanelStore.setState({ view: 'home' });
    store().openSheet('ai');
    expect(store().sheet).toBe('ai');
    expect(useAiPanelStore.getState().view).toBe('proposal');
  });

  it('the preview does not touch scene, past or dirty', () => {
    const scene = store().scene;
    store().setAiPhase('review');
    store().setAiPreview({ ...scene!, items: [] }, null);
    expect(store().scene).toBe(scene);
    expect(store().past).toHaveLength(0);
    expect(store().dirty).toBe(false);
    expect(store().aiPreview).not.toBeNull();
    store().setAiPhase('idle');
    expect(store().aiPreview).toBeNull();
  });

  it('markSaved, addProducts and applyAiProposal still work while locked', () => {
    store().setAiPhase('review');
    store().markSaved(9);
    expect(store().version).toBe(9);
    store().addProducts([{ ...store().products[USER_PRODUCT_ID]!, id: 'extra-product' }]);
    expect(store().products['extra-product']).toBeDefined();
    expect(store().applyAiProposal(proposalOf(), ALL_SELECTED).ok).toBe(true);
    expect(store().past).toHaveLength(1);
    expect(store().aiPhase).toBe('idle');
  });

  it('a save resolving during pending updates the version', () => {
    store().setAiPhase('pending');
    store().markSaved(7, store().scene!);
    expect(store().version).toBe(7);
  });

  it('entering pending clears selection, picks, drafts and notices', () => {
    useEditorStore.setState({
      selectedId: 'item-user-1', selectedCapturedId: 'c', surfacePick: {} as never, replaceTarget: { kind: 'item', id: 'x' },
      deleteTarget: 'x', structureDrafts: [], placementNotice: 'n', wallPick: true,
    });
    store().setAiPhase('pending');
    expect(store()).toMatchObject({
      selectedId: null, selectedCapturedId: null, surfacePick: null, replaceTarget: null, deleteTarget: null,
      structureDrafts: null, placementNotice: null, wallPick: false,
    });
  });

  it('load() of another design leaves no lock or preview behind', () => {
    store().setAiPhase('review');
    store().setAiPreview(store().scene, null);
    loadFixture();
    expect(store().aiPhase).toBe('idle');
    expect(store().aiPreview).toBeNull();
  });
});

describe('computeReplacement', () => {
  it('swaps a floor item in place and refuses a product that does not allow the anchor', () => {
    const { room, scene, products } = store();
    const sofaAlt = products[otherProductOf('sehpa')]!;
    const ok = computeReplacement(room!, scene!, products, 'item-user-1', sofaAlt);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.items.find((i) => i.id === 'item-user-1')?.productId).toBe(sofaAlt.id);
    const curtain = products[chosenProductOf('perde')]!;
    expect(computeReplacement(room!, scene!, products, 'item-user-1', curtain)).toEqual({ ok: false, reason: 'editor.replaceAnchorRefused' });
    expect(computeReplacement(room!, scene!, products, 'nope', sofaAlt).ok).toBe(false);
  });
});

describe('AI-07 E6f fitOpeningProduct', () => {
  const resize = () => proposalOf().openingResizes![0]!;
  /** The room after the approved PATCH: the side window at the suggestion's `to` size and offset. */
  const resizeRoom = () => {
    const r = resize();
    store().setRoom({ ...store().room!, openings: store().room!.openings.map((o) => (o.id === r.openingId ? { ...o, ...r.to } : o)) });
  };
  const userRail = { id: 'user-rail', wallIndex: 0, offset: 2.85, length: 2.1, height: 2.25 };

  it('is locked while a proposal is pending or in review, and works after the apply', () => {
    const r = resize();
    for (const phase of ['pending', 'review'] as const) {
      store().setAiPhase(phase);
      const before = store().scene;
      store().fitOpeningProduct(r.openingId, { productId: r.productId });
      expect(store().scene).toBe(before);
      expect(store().past).toHaveLength(0);
    }
    store().setAiPhase('review');
    expect(store().applyAiProposal(proposalOf(), ALL_SELECTED).ok).toBe(true);
    expect(store().aiPhase).toBe('idle');
    store().fitOpeningProduct(r.openingId, { productId: r.productId });
    expect(store().scene!.openings.find((o) => o.openingId === r.openingId)?.productId).toBe(r.productId);
    expect(store().past).toHaveLength(2);
  });

  it('fits the product and widens a user-made rail over the old window in ONE undo step; the room change stays', () => {
    const r = resize();
    store().commit((s) => ({ ...s, curtainRails: [userRail] }));
    const before = store().scene!;
    resizeRoom();
    const pastBefore = store().past.length;
    store().fitOpeningProduct(r.openingId, { productId: r.productId }, { oldSpan: { offset: r.from.offset, width: r.from.width } });
    expect(store().past).toHaveLength(pastBefore + 1);
    const after = store().scene!;
    expect(after.openings.find((o) => o.openingId === r.openingId)?.productId).toBe(r.productId);
    const rail = after.curtainRails!.find((x) => x.id === 'user-rail')!;
    // railForWindow of the 2.00 m window at 2.90: 2.75 .. 5.05; never shorter than the user's rail.
    expect(rail.offset).toBeCloseTo(2.75, 6);
    expect(rail.offset + rail.length).toBeCloseTo(5.05, 6);
    expect(rail.height).toBeGreaterThanOrEqual(userRail.height);
    store().undo();
    expect(store().scene!.openings).toEqual(before.openings);
    // The room change is not undoable and its reconcile (CV2-16d0b) already moved the user's rail with the window (2.85 / 2.1 ->
    // 2.75 / 2.3: the window grew by 0.2 about its centre). One undo reverts only the fit step, back to that reconciled rail.
    const undone = store().scene!.curtainRails!.find((x) => x.id === 'user-rail')!;
    expect(undone.offset).toBeCloseTo(2.75, 6);
    expect(undone.length).toBeCloseTo(2.3, 6);
    expect(store().room!.openings.find((o) => o.id === r.openingId)).toMatchObject(r.to);
  });

  it('leaves rails elsewhere alone and needs no rail patch for a door', () => {
    const r = resize();
    const other = { id: 'other', wallIndex: 2, offset: 1.35, length: 2.7, height: 2.4 };
    store().commit((s) => ({ ...s, curtainRails: [other] }));
    resizeRoom();
    store().fitOpeningProduct(r.openingId, { productId: r.productId }, { oldSpan: { offset: r.from.offset, width: r.from.width } });
    expect(store().scene!.curtainRails).toEqual([other]);
  });
});
