// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { testI18n } from '../test-i18n';
import type { EditorProduct } from './editor.api';
import { computeBeddingFold, useEditorStore } from './editor.store';
import { guestsOf } from './guests';
import { cacheFamilyMembers, clearFamilyMembers } from './beddingFit';
import { allBeddingProducts, bedItem, bedOf, duvetOf, guestRoom, guestScene, pillow1, state } from './bedding.fixtures';
import { issueText } from './issues';
import { GuestListSheet } from './sheets/GuestListSheet';

// 66-E E6a: the "Katlı göster" toggle, `setBeddingFold` and the "shown folded" toast. Draped fixtures follow rule version 4 (as editor.bedding.drape.test.ts).
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const SIDE = 0.075, FOOT = 0.075;
const FOLD: Record<number, { w: number; d: number }> = { 90: { w: 0.775, d: 0.5375 }, 160: { w: 1.0, d: 0.55 }, 180: { w: 1.1, d: 0.6 } };
const draped = (widthCm: number): EditorProduct => {
  const id = `dd-${widthCm}`, refW = widthCm / 100, down = 0.3;
  const width = refW + 0.025 + 2 * SIDE, depth = 2.0 + 0.008 - 0.55 + FOOT, height = down + 0.13;
  const asset = { id: `a-${id}`, version: 1, tier: 'TIER_1', glbUrl: '/d.glb', boundsWidth: width, boundsDepth: depth, boundsHeight: height };
  const fold = { glbUrl: '/f.glb', mobileGlbUrl: '/f-m.glb', boundsWidth: FOLD[widthCm]!.w, boundsDepth: FOLD[widthCm]!.d, boundsHeight: 0.24, triangleCount: 1, fileSize: 1 };
  return { ...duvetOf(160), id, slug: id, name: `Yorgan ${widthCm}`, familyId: 'dd-fam', width, depth, height, asset, currentValidatedAsset: { ...asset, drape: { version: 4, side: SIDE, foot: FOOT, down, refW, refL: 2.0 }, fold } };
};
const family = [90, 160, 180].map(draped);
const lowBed = bedOf(160, { id: 'bed-low', slug: 'bed-low', height: 0.31 }); // seat 0.279: 0.279 - 0.30 < 0.02, so only the folded model fits
const products = [...allBeddingProducts, ...family, lowBed];

let root: Root, host: HTMLDivElement, i18n: I18n;
const q = (sel: string) => host.querySelector<HTMLElement>(sel);
const guests = () => guestsOf(state().scene!, 'bed');
const load = (items = [bedItem(160)]) => {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, scene: guestScene(items), products });
  useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT' });
  clearFamilyMembers();
  cacheFamilyMembers('dd-fam', family);
};
const openList = () => {
  act(() => state().select('bed'));
  act(() => root.render(<I18nextProvider i18n={i18n}><GuestListSheet onClose={() => {}} /></I18nextProvider>));
};

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  i18n = await testI18n('tr');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('66-E E6a: setBeddingFold and the guest-list toggle (flag on)', () => {
  beforeEach(() => vi.stubEnv('VITE_DECLARE_BEDDING_DRAPE', '1'));

  it('the toggle shows only for the drape+fold guest, reflects fold, and one click is one undo entry that undo restores', () => {
    load();
    expect(state().addOnTop('bed', family[1]!).ok).toBe(true);
    expect(state().addOnTop('bed', pillow1).ok).toBe(true);
    openList();
    const buttons = [...host.querySelectorAll<HTMLElement>('[data-testid="guest-fold"]')];
    expect(buttons).toHaveLength(1); // the pillow has none
    expect(buttons[0]!.getAttribute('aria-pressed')).toBe('false');
    expect(buttons[0]!.getAttribute('aria-label')).toBe('Katlı göster: Yorgan 160');
    expect(buttons[0]!.className).toContain('size-11');
    const draped0 = guests().find((g) => g.productId === 'dd-160')!;
    const pastBefore = state().past.length;
    act(() => buttons[0]!.click());
    const folded = guests().find((g) => g.productId === 'dd-160')!;
    expect(folded.fold).toBe(true);
    expect(folded.position.y).toBeCloseTo(0.495, 9); // the seat plane (seat - 0), not seat - down
    expect(folded.position.z).toBeCloseTo(3 + 2.05 / 2 - 0.55 / 2, 9); // the folded spot at the foot zone
    expect(state().past.length).toBe(pastBefore + 1);
    expect(state().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(q('[data-testid="guest-fold"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(state().placementNotice).toBeNull(); // a chosen state is not announced
    act(() => state().undo());
    expect(guests().find((g) => g.productId === 'dd-160')).toEqual(draped0);
    act(() => q('[data-testid="guest-fold"]')!.click());
    act(() => q('[data-testid="guest-fold"]')!.click());
    const back = guests().find((g) => g.productId === 'dd-160')!;
    expect('fold' in back).toBe(false);
    expect(back.position).toEqual(draped0.position);
  });

  it('a bedding guest without fold metadata is a no-op (same scene, no undo entry, no toggle)', () => {
    load();
    expect(state().addOnTop('bed', duvetOf(160)).ok).toBe(true);
    const id = guests()[0]!.id, scene = state().scene, past = state().past.length;
    expect(state().setBeddingFold(id, true)).toEqual({ ok: true, value: undefined });
    expect(state().scene).toBe(scene);
    expect(state().past.length).toBe(past);
    openList();
    expect(q('[data-testid="guest-fold"]')).toBeNull();
  });

  it('refuses draping where only the folded model fits (fold-required) and changes nothing', () => {
    load([bedItem(160, { productId: 'bed-low' })]);
    expect(state().addOnTop('bed', family[1]!).ok).toBe(true);
    const id = guests()[0]!.id;
    expect(guests()[0]!.fold).toBe(true);
    const scene = state().scene;
    expect(state().setBeddingFold(id, false)).toEqual({ ok: false, reason: 'editor.surface.fold-required' });
    expect(state().scene).toBe(scene);
    expect(state().placementNotice).toBe('editor.surface.fold-required');
  });

  it('refuses folding where not even the folded model fits (fold-fit); the guard keeps a missing guest or host a no-op', () => {
    load([bedItem(90)]);
    const bed = state().scene!.items[0]!;
    const wide = { id: 'g', productId: 'dd-180', variantId: null, assetVersion: 1, anchor: 'SURFACE' as const, parentItemId: 'bed', rotationY: 0, position: bed.position, origin: 'MANUAL' as const };
    const scene = { ...state().scene!, items: [bed, wide] };
    const result = computeBeddingFold(guestRoom, scene, state().products, 'g', true);
    expect(result).toEqual({ ok: false, reason: 'editor.surface.fold-fit' });
    expect(computeBeddingFold(guestRoom, scene, state().products, 'nope', true)).toEqual({ ok: true, value: scene });
  });

  it('announces a state set automatically (add on top on a low bed, bed replace) but not a chosen one', () => {
    load([bedItem(160, { productId: 'bed-low' })]);
    expect(state().addOnTop('bed', family[1]!).ok).toBe(true);
    expect(state().placementNotice).toBe('editor.bedding.folded');
    expect(i18n.t('editor.bedding.folded')).toBe('Yorgan katlı gösterildi');
    useEditorStore.setState({ placementNotice: null });
    load();
    expect(state().addOnTop('bed', family[1]!).ok).toBe(true);
    expect(state().placementNotice).toBeNull();
    expect(state().replaceItem('bed', lowBed)).toEqual({ ok: true, value: undefined });
    expect(guests()[0]!.fold).toBe(true);
    expect(state().placementNotice).toBe('editor.bedding.folded');
  });

  it('a duplicated bed whose folded guest comes along with a new id is not announced as folded automatically', () => {
    load([bedItem(160, { productId: 'bed-low' })]);
    expect(state().addOnTop('bed', family[1]!).ok).toBe(true);
    useEditorStore.setState({ placementNotice: null });
    expect(guests()[0]!.fold).toBe(true);
    const copy = state().duplicateItem('bed'); // today a copy brings no guests; the guard (explicitFold around the commit) keeps a copied fold from ever being announced
    expect(copy, JSON.stringify(copy)).toMatchObject({ ok: true });
    expect(state().placementNotice).not.toBe('editor.bedding.folded');
  });

  it('undo and redo clear the folded notice', () => {
    load([bedItem(160, { productId: 'bed-low' })]);
    expect(state().addOnTop('bed', family[1]!).ok).toBe(true);
    expect(state().placementNotice).toBe('editor.bedding.folded');
    state().undo();
    expect(state().placementNotice).toBeNull();
    useEditorStore.setState({ placementNotice: 'editor.bedding.folded' });
    state().redo();
    expect(state().placementNotice).toBeNull();
  });

  it('every draped-bedding reason of a validation issue renders its editor.surface text (tr)', () => {
    for (const reason of ['drape-offset', 'drape-rotation', 'fold-invalid', 'fold-required', 'fold-fit', 'drape-undersize', 'drape-host'])
      expect(issueText(i18n.t, { code: 'ANCHOR_SURFACE', severity: 'BLOCK', itemIds: ['a', 'b'], message: 'x', details: { reason } })).toBe(i18n.t(`editor.surface.${reason}`));
    expect(issueText(i18n.t, { code: 'ANCHOR_SURFACE', severity: 'BLOCK', itemIds: ['a'], message: 'x', details: { reason: 'drape-offset' } })).toBe('Yorgan yatağın ayak ucuna oturmalı');
  });
});

describe('66-E E6a: flag off', () => {
  it('no toggle, no fold, no toast: the drape products are flat', () => {
    load();
    expect(state().addOnTop('bed', family[1]!).ok).toBe(true);
    expect(state().placementNotice).toBeNull();
    expect(guests().some((g) => g.fold)).toBe(false);
    const id = guests()[0]!.id, scene = state().scene;
    expect(state().setBeddingFold(id, true)).toEqual({ ok: true, value: undefined });
    expect(state().scene).toBe(scene);
    openList();
    expect(q('[data-testid="guest-fold"]')).toBeNull();
  });
});
