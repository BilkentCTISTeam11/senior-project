import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { guestsOf } from './guests';
import { BEDDING_LEAVES, bedItem, bedOf, duvetOf, greyOf, pillow1, spreadOf, throwBig, allBeddingProducts, guestRoom, guestScene, state } from './bedding.fixtures';
import { slotLabelKey } from './beddingSlots';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

// 66-E E6b (web): the exclusive top and sheet slots, replaced in one commit; pillows and throws stay additive; flag off is today's behaviour.
const sheetOf = (id: string): EditorProduct => ({
  ...duvetOf(160), id, slug: id, name: `Çarşaf ${id}`, categorySlug: 'carsaf', familyId: undefined, familyAxis: undefined, familyMemberCount: undefined,
  width: 1.65, depth: 2.0, height: 0.02,
});
const sheetA = sheetOf('sheet-a'), sheetB = sheetOf('sheet-b');
const bed = bedOf(160, { softHostGuests: [...BEDDING_LEAVES, 'carsaf'] });
const loadAll = () => {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, scene: guestScene([bedItem(160)]), products: [...allBeddingProducts, bed, sheetA, sheetB] });
  useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT' });
};
const guests = () => guestsOf(state().scene!, 'bed');
const ids = () => guests().map((g) => g.productId).sort();
const add = (p: EditorProduct) => expect(state().addOnTop('bed', p).ok).toBe(true);

describe('66-E E6b: exclusive slots (flag on)', () => {
  beforeEach(() => { vi.stubEnv('VITE_DECLARE_BEDDING_DRAPE', '1'); loadAll(); });
  afterEach(() => vi.unstubAllEnvs());

  it('a bedspread replaces the duvet in one undo entry, with a notice naming the replaced product; and the reverse', () => {
    add(duvetOf(160));
    const past = state().past.length;
    add(spreadOf(160));
    expect(ids()).toEqual(['spread-160']);
    expect(state().past.length).toBe(past + 1);
    expect(state().placementNotice).toBe('editor.bedding.topReplaced');
    expect(state().placementNoticeParams).toEqual({ key: 'editor.bedding.topReplaced', values: { name: 'Yorgan 160' } });
    state().undo();
    expect(ids()).toEqual(['duvet-160']);
    add(spreadOf(160)); // spread replaces the duvet again; now the reverse
    state().clearPlacementNotice();
    add(duvetOf(160));
    expect(ids()).toEqual(['duvet-160']);
    expect(state().placementNotice).toBe('editor.bedding.topReplaced');
    expect(state().validation!.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
  });

  it('two duvets: the new one replaces the old', () => {
    add(duvetOf(160));
    add(greyOf(160));
    expect(ids()).toEqual(['grey-160']);
  });

  it('pillows and throws stay additive and survive; a throw lying over a removed duvet comes down in the same commit', () => {
    add(duvetOf(160));
    add(throwBig);
    add(pillow1);
    add(pillow1);
    const throwOn = () => guests().find((g) => g.productId === 'throw-big')!;
    const lifted = throwOn().position.y;
    expect(lifted).toBeGreaterThan(1.1 * 0.45); // over the 5 cm duvet
    add(spreadOf(160));
    expect(ids()).toEqual(['pillow-1', 'pillow-1', 'spread-160', 'throw-big']);
    expect(throwOn().position.y).toBeLessThan(lifted);
    expect(state().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  });

  it('a throw over a duvet stays allowed (not exclusive with the top slot)', () => {
    add(duvetOf(160));
    add(throwBig);
    expect(ids()).toEqual(['duvet-160', 'throw-big']);
    expect(state().placementNotice).toBeNull();
  });

  it('a second sheet replaces the first; the sheet and the duvet coexist', () => {
    add(sheetA);
    add(duvetOf(160));
    expect(ids()).toEqual(['duvet-160', 'sheet-a']);
    add(sheetB);
    expect(ids()).toEqual(['duvet-160', 'sheet-b']);
    expect(state().placementNotice).toBe('editor.bedding.sheetReplaced');
    expect(state().validation!.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
  });

  it('replacing a guest by a product of the exclusive slot pushes the other one out (replace flow)', () => {
    add(duvetOf(160));
    add(throwBig);
    const throwId = guests().find((g) => g.productId === 'throw-big')!.id;
    // Swap the throw for a bedspread: it takes the top slot, the duvet goes.
    expect(state().replaceItem(throwId, spreadOf(160)).ok).toBe(true);
    expect(ids()).toEqual(['spread-160']);
  });

  it('the surface-pick drop replaces too', () => {
    add(duvetOf(160));
    expect(state().addItem(spreadOf(160)).ok).toBe(true);
    state().previewSurface({ x: 3, y: 4, z: 3.3 }, { x: 0, y: -1, z: 0 });
    expect(state().placeSurface()).toBe(true);
    expect(ids()).toEqual(['spread-160']);
  });

  it('the guest list row labels the slot', () => {
    expect(slotLabelKey('yastik')).toBe('editor.bedding.slot.pillow');
    expect(slotLabelKey('carsaf')).toBe('editor.bedding.slot.sheet');
    expect(slotLabelKey('yorgan-nevresim')).toBe('editor.bedding.slot.top');
    expect(slotLabelKey('yatak-ortusu')).toBe('editor.bedding.slot.top');
    expect(slotLabelKey('battaniye')).toBe('editor.bedding.slot.throw');
    expect(slotLabelKey('kanepe')).toBeNull();
    for (const [loc, texts] of [[tr, ['Yastık', 'Çarşaf', 'Üst örtü', 'Battaniye', 'Üst örtü değiştirildi']], [en, ['Pillow', 'Fitted sheet', 'Top cover', 'Throw', 'Top cover replaced']]] as const) {
      const b = (loc as typeof en).editor.bedding;
      expect([b.slot.pillow, b.slot.sheet, b.slot.top, b.slot.throw, b.topReplaced]).toEqual(texts);
    }
  });
});

describe('66-E E6b: flag off is today', () => {
  beforeEach(() => loadAll());
  it('a bedspread does not replace a duvet and the label is hidden', () => {
    add(duvetOf(160));
    state().addOnTop('bed', spreadOf(160));
    expect(ids()).toContain('duvet-160');
    expect(state().placementNotice).not.toBe('editor.bedding.topReplaced');
    expect(slotLabelKey('yastik')).toBeNull();
  });
});

