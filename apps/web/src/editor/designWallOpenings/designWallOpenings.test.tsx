// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as EngineModule from '@keyif/scene-engine';
import { effectiveRoom } from '@keyif/scene-engine';
import { SceneDocumentSchema, emptyScene, rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { createInstance } from 'i18next';
import { useEditorStore } from '../editor.store';
import { FloorPlanView } from '../FloorPlanView';
import { product, room as baseRoom } from '../recessTestKit';
import { DesignedOpeningCards } from './DesignedOpeningCards';
import {
  addDesignedOpening,
  deleteDesignedOpening,
  designWallOpeningRefusalText,
  designWallOpeningsAvailable,
  DESIGN_WALL_OPENINGS_UNAVAILABLE_TEXT,
} from './designWallOpeningActions';
import { registerEditorHome, resetEditorHomes, sharedWallIdsOf } from './sharedWallIds';
import tr from '../../i18n/locales/tr.json';
import en from '../../i18n/locales/en.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
const roots: ReturnType<typeof createRoot>[] = [];

const sharedSpy = vi.hoisted(() => ({ bodies: [] as { a: { spaceId: string; wallIndex: number }; b: { spaceId: string; wallIndex: number } }[] }));
vi.mock('@keyif/scene-engine', async (original) => {
  const actual = await original<typeof EngineModule>();
  return { ...actual, sharedWalls: () => ({ bodies: sharedSpy.bodies, notes: [], byRoom: new Map(), inferred: [], emptyStairHalls: [] }) };
});

const room: RoomDocument = { ...baseRoom, floorPolygon: rectangularRoomPolygon(5, 4), ceilingHeight: 2.7, walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }] };
const state = () => useEditorStore.getState();
const input = { wallIndex: 0, along: 2.5, width: 1.2, type: 'WINDOW' as const };
const load = (over: Partial<ReturnType<typeof state>> = {}, scene: SceneDocument = emptyScene('r')) =>
  useEditorStore.setState({ room, scene, roomId: 'room-1', readOnly: false, designWallOpeningsEnabled: true, past: [], future: [], dirty: false, ...over });

beforeEach(() => {
  resetEditorHomes();
  sharedSpy.bodies = [];
  load();
});
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = '';
});

describe('availability (the honest fallback of M9)', () => {
  it('needs the API feature bit AND this build declaring the capability', () => {
    expect(designWallOpeningsAvailable(true, true)).toBe(true);
    expect(designWallOpeningsAvailable(false, true)).toBe(false);
    expect(designWallOpeningsAvailable(true, false)).toBe(false);
    expect(designWallOpeningsAvailable()).toBe(true); // store flag on; vitest declares by default
    load({ designWallOpeningsEnabled: false });
    expect(designWallOpeningsAvailable()).toBe(false);
  });
  it('the fallback text is the same in the code constant and in tr, and en has one', () => {
    expect(DESIGN_WALL_OPENINGS_UNAVAILABLE_TEXT).toBe('Perdeyi yerleştirmek için bu duvara pencere eklemen gerekiyor.');
    expect(tr.editor.designWallOpenings.unavailable).toBe(DESIGN_WALL_OPENINGS_UNAVAILABLE_TEXT);
    expect(en.editor.designWallOpenings.unavailable.length).toBeGreaterThan(10);
  });
  it('unavailable: add changes nothing', () => {
    load({ designWallOpeningsEnabled: false });
    expect(addDesignedOpening(input)).toEqual({ ok: false, issue: { code: 'UNAVAILABLE' } });
    expect(state().past).toHaveLength(0);
  });
});

describe('addDesignedOpening / deleteDesignedOpening: one commit, one undo step', () => {
  it('adds a window in ONE undo step, never touching the room document; undo and redo restore the same id', () => {
    const roomBefore = state().room;
    const r = addDesignedOpening({ ...input, style: 'GLAZED' });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error('unreachable');
    expect(state().past).toHaveLength(1);
    expect(state().room).toBe(roomBefore);
    expect(JSON.stringify(state().room)).toBe(JSON.stringify(room));
    expect(effectiveRoom(state().room!, state().scene!).openings.map((o) => o.id)).toEqual([r.openingId]);
    state().undo();
    expect(state().scene!.designZones).toBeUndefined();
    state().redo();
    expect(effectiveRoom(state().room!, state().scene!).openings.map((o) => o.id)).toEqual([r.openingId]);
  });

  it('a refusal changes nothing and has a plain text in TR and EN', async () => {
    const r = addDesignedOpening({ ...input, wallIndex: 9 });
    expect(r).toMatchObject({ ok: false, issue: { code: 'WALL_NOT_FOUND' } });
    expect(state().past).toHaveLength(0);
    const t = (lng: string) => {
      const i18n = createInstance();
      void i18n.init({ lng, resources: { tr: { translation: tr }, en: { translation: en } }, interpolation: { escapeValue: false } });
      return i18n.t.bind(i18n);
    };
    const issues = ['WALL_IDS_MISSING', 'WALL_NOT_FOUND', 'WALL_SHARED', 'DESIGN_ZONE_OUTSIDE_ROOM', 'DESIGN_ZONE_GEOMETRY', 'WALL_OPENING_OVERLAPS_OPENING', 'WALL_OPENING_OVER_SOLID'] as const;
    for (const code of issues)
      for (const lng of ['tr', 'en']) {
        const text = designWallOpeningRefusalText(t(lng) as never, { code });
        expect(text, `${lng} ${code}`).not.toMatch(/^editor\./);
        expect(text.length).toBeGreaterThan(10);
      }
    expect(designWallOpeningRefusalText(t('tr') as never, { code: 'UNAVAILABLE' })).toBe(DESIGN_WALL_OPENINGS_UNAVAILABLE_TEXT);
  });

  it('refuses a wall the room shares with a neighbour of its home (WALL_SHARED) and accepts the other walls', () => {
    registerEditorHome('room-1', 'space-a', {
      updatedAt: 'v1',
      spaces: [{ id: 'space-a', room }],
    } as never);
    sharedSpy.bodies = [{ a: { spaceId: 'space-a', wallIndex: 0 }, b: { spaceId: 'space-b', wallIndex: 2 } }];
    expect([...sharedWallIdsOf('room-1', room)!]).toEqual(['w0']);
    expect(addDesignedOpening(input)).toMatchObject({ ok: false, issue: { code: 'WALL_SHARED' } });
    expect(addDesignedOpening({ ...input, wallIndex: 1, along: 2 }).ok).toBe(true);
    // a standalone room (no home registered) and a stale polygon know no neighbours
    expect(sharedWallIdsOf('other', room)).toBeUndefined();
    expect(sharedWallIdsOf('room-1', { ...room, floorPolygon: rectangularRoomPolygon(6, 4) })).toBeUndefined();
  });

  it('delete removes the zone, its look, the rails over it AND the curtains on them in one undo step; not gated by availability', () => {
    const r = addDesignedOpening({ ...input, style: 'GLAZED' });
    if (!r.ok) throw new Error('unreachable');
    const rail = { id: 'rail1', wallIndex: 0, offset: 1.75, length: 1.5, height: 2.1, mount: 'WALL' as const };
    const curtain = { id: 'c1', productId: 'curtain', variantId: null, assetVersion: 1, position: { x: 2.5, y: 0.1, z: 0.2 }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' };
    const keep = { id: 'sofa', productId: 'sofa', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
    useEditorStore.setState({
      scene: { ...state().scene!, curtainRails: [rail], items: [curtain as never, keep as never] },
      products: { curtain: product('curtain', { anchorType: 'WALL', categorySlug: 'perde', width: 1.4, depth: 0.12, height: 2.5 }) } as never,
      selectedId: 'c1',
    });
    const depth = state().past.length;
    const products = state().products;
    load({ designWallOpeningsEnabled: false, products, selectedId: 'c1' }, state().scene!);
    useEditorStore.setState({ past: new Array(depth).fill(emptyScene('r')) });
    expect(deleteDesignedOpening(r.openingId)).toBe(true);
    expect(state().past).toHaveLength(depth + 1);
    expect(state().scene!.designZones).toBeUndefined();
    expect(state().scene!.openings).toEqual([]);
    expect(state().scene!.curtainRails).toEqual([]);
    // B1: the curtain went with its rail (else CURTAIN_NOT_ON_RAIL would block every save); the unrelated item stays; the selection is cleared
    expect(state().scene!.items.map((i) => i.id)).toEqual(['sofa']);
    expect(state().selectedId).toBeNull();
    state().undo();
    expect(state().scene!.items).toHaveLength(2);
    expect(state().scene!.curtainRails).toHaveLength(1);
    expect(state().scene!.designZones).toHaveLength(1);
    expect(deleteDesignedOpening('dz:missing')).toBe(false);
  });
});

function mount(node: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(node));
  return container;
}
const withWindow = () => {
  const r = addDesignedOpening({ ...input, type: 'DOOR', width: 1.5 });
  if (!r.ok) throw new Error('unreachable');
  return r;
};

describe('the "Kapı & pencere" list row', () => {
  it('shows a designed row with the badge, look and Sil; no size, swing or product fields; Sil deletes it in one step', () => {
    const r = withWindow();
    const container = mount(<DesignedOpeningCards />);
    const card = container.querySelector('[data-testid="designed-opening-card"]')!;
    expect(card).not.toBeNull();
    expect(container.querySelector('[data-testid="designed-opening-badge"]')!.textContent).toBe(en.editor.designWallOpenings.badge);
    expect(card.querySelectorAll('input')).toHaveLength(0);
    expect(card.querySelectorAll('[aria-pressed]').length).toBeGreaterThan(0); // colours
    const depth = state().past.length;
    act(() => (container.querySelector('[data-testid="designed-opening-remove"]') as HTMLElement).click());
    expect(state().past).toHaveLength(depth + 1);
    expect(state().scene!.designZones).toBeUndefined();
    expect(r.openingId.startsWith('dz:')).toBe(true);
  });
  it('renders nothing for a room without designed openings', () => {
    expect(mount(<DesignedOpeningCards />).querySelector('[data-testid="designed-opening-card"]')).toBeNull();
  });
});

describe('the plan draws the designed opening', () => {
  it('one opening glyph per designed opening, a window in blue, from the effective room; a plain room draws none', () => {
    const plain = mount(<FloorPlanView />);
    expect(plain.querySelectorAll('[data-testid="opening-plan"]')).toHaveLength(0);
    act(() => roots.splice(0).forEach((r) => r.unmount()));
    document.body.innerHTML = '';
    const r = addDesignedOpening(input);
    if (!r.ok) throw new Error('unreachable');
    const container = mount(<FloorPlanView />);
    const glyphs = [...container.querySelectorAll('[data-testid="opening-plan"]')];
    expect(glyphs).toHaveLength(1);
    expect(glyphs[0]!.querySelector('line')!.getAttribute('stroke')).toBe('#5b8fc9');
    // wall 0 runs along z = 0 from x = 0; offset 1.9, width 1.2
    expect(Number(glyphs[0]!.querySelector('line')!.getAttribute('x1'))).toBeCloseTo(1.9, 6);
    expect(Number(glyphs[0]!.querySelector('line')!.getAttribute('x2'))).toBeCloseTo(3.1, 6);
  });
});

describe('no room write', () => {
  it('the raw room never contains a dz: opening, so no writer can PATCH one', () => {
    withWindow();
    expect(state().room!.openings.some((o) => o.id.startsWith('dz:'))).toBe(false);
    const scene = SceneDocumentSchema.parse(state().scene);
    expect(scene.designZones).toHaveLength(1);
  });
});
