// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { api, ApiError } from '../../api/client';
import type * as ClientModule from '../../api/client';
import type * as EditorApiModule from '../editor.api';
import type * as I18n from 'react-i18next';
import type { RoomView } from '../../rooms/rooms.api';
import { fetchProductsBatch } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { type AiOpeningResize } from './ai.types';
import { clone, fixture, loadFixture, proposalOf } from './aiTestKit';
import { openingResizeState, type OpeningResizeResult, useOpeningResize } from './useOpeningResize';

vi.mock('../../api/client', async (importOriginal) => ({ ...(await importOriginal<typeof ClientModule>()), api: vi.fn() }));
vi.mock('../editor.api', async (importOriginal) => ({ ...(await importOriginal<typeof EditorApiModule>()), fetchProductsBatch: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof I18n>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiMock = vi.mocked(api);
const store = () => useEditorStore.getState();
const resize = (): AiOpeningResize => proposalOf().openingResizes![0]!;
const UPDATED_AT = '2026-10-30T10:00:00.000Z';
const roomView = (document: RoomDocument, over: Partial<RoomView> = {}): RoomView => ({
  id: 'room-1', name: 'Salon', source: 'TEMPLATE', originClass: 'A', isTemplate: false, templateKey: null, area: 22.68,
  ceilingHeight: document.ceilingHeight, document, designCount: 1, homeId: null, spaceId: null, createdAt: UPDATED_AT, updatedAt: UPDATED_AT, ...over,
});
const resizedRoom = (r = resize()): RoomDocument => ({
  ...clone(fixture.room), openings: fixture.room.openings.map((o) => (o.id === r.openingId ? { ...o, ...r.to } : o)),
});
const patches = () => apiMock.mock.calls.filter(([, init]) => (init as { method?: string } | undefined)?.method === 'PATCH');

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
type Approve = (r: AiOpeningResize) => Promise<OpeningResizeResult>;
let latest: Approve | undefined;
const keep = (approve: Approve) => {
  latest = approve;
};

function Harness({ onApprove }: { onApprove: (approve: Approve) => void }) {
  const { approve } = useOpeningResize();
  useEffect(() => onApprove(approve));
  return null;
}

beforeEach(() => {
  apiMock.mockReset();
  vi.mocked(fetchProductsBatch).mockImplementation(async (ids) => fixture.products.filter((p) => ids.includes(p.id)).map(clone));
  loadFixture();
  useEditorStore.setState({ readOnly: false, aiPhase: 'idle' });
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  client.setQueryData(['room', 'room-1'], roomView(clone(fixture.room)));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<QueryClientProvider client={client}><Harness onApprove={keep} /></QueryClientProvider>));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
});

const run = async (r: AiOpeningResize = resize()) => {
  let out: OpeningResizeResult | undefined;
  await act(async () => {
    out = await latest!(r);
  });
  return out!;
};

describe('AI-07 E6f openingResizeState', () => {
  it('tells the from size, the to size (within 1 mm) and anything else apart', () => {
    const r = resize();
    expect(openingResizeState(fixture.room, r)).toBe('FROM');
    expect(openingResizeState(resizedRoom(), r)).toBe('TO');
    const nudged = { ...fixture.room, openings: fixture.room.openings.map((o) => (o.id === r.openingId ? { ...o, offset: o.offset + 0.0009 } : o)) };
    expect(openingResizeState(nudged, r)).toBe('FROM');
    const moved = { ...fixture.room, openings: fixture.room.openings.map((o) => (o.id === r.openingId ? { ...o, offset: o.offset + 0.01 } : o)) };
    expect(openingResizeState(moved, r)).toBe('STALE');
    expect(openingResizeState({ openings: fixture.room.openings.filter((o) => o.id !== r.openingId) }, r)).toBe('STALE');
  });
});

describe('AI-07 E6f useOpeningResize', () => {
  it('success: one PATCH with every opening and baseUpdatedAt, then the product and the widened rail in ONE undo step', async () => {
    const r = resize();
    const userRail = { id: 'user-rail', wallIndex: 0, offset: 2.85, length: 2.1, height: 2.25 };
    store().commit((s) => ({ ...s, curtainRails: [userRail] }));
    const before = store().scene!;
    const pastBefore = store().past.length;
    apiMock.mockImplementation(async () => roomView(resizedRoom(), { updatedAt: '2026-10-30T10:05:00.000Z' }));

    expect(await run(r)).toEqual({ ok: true, resized: true });
    expect(patches()).toHaveLength(1);
    const [path, init] = patches()[0]!;
    expect(path).toBe('/rooms/room-1');
    const body = (init as { body: { openings: { id: string }[]; structureOpenings: unknown[]; baseUpdatedAt: string } }).body;
    expect(body.baseUpdatedAt).toBe(UPDATED_AT);
    expect(body.structureOpenings).toEqual([]);
    expect(body.openings.map((o) => o.id)).toEqual(fixture.room.openings.map((o) => o.id));
    expect(body.openings.find((o) => o.id === r.openingId)).toMatchObject(r.to);
    expect(client.getQueryData<RoomView>(['room', 'room-1'])?.updatedAt).toBe('2026-10-30T10:05:00.000Z');

    expect(store().room!.openings.find((o) => o.id === r.openingId)).toMatchObject(r.to);
    expect(store().scene!.openings.find((o) => o.openingId === r.openingId)?.productId).toBe(r.productId);
    const rail = store().scene!.curtainRails!.find((x) => x.id === 'user-rail')!;
    expect(rail.offset + rail.length).toBeCloseTo(5.05, 6);
    expect(store().past).toHaveLength(pastBefore + 1);
    store().undo();
    expect(store().scene!.openings).toEqual(before.openings);
    // The room change is not undoable and its reconcile (CV2-16d0b) already moved the user's rail with the window (2.85 / 2.1 ->
    // 2.75 / 2.3: the window grew by 0.2 about its centre). One undo reverts only the fit step, back to that reconciled rail.
    const undone = store().scene!.curtainRails!.find((x) => x.id === 'user-rail')!;
    expect(undone.offset).toBeCloseTo(2.75, 6);
    expect(undone.length).toBeCloseTo(2.3, 6);
    // The room change itself is not undone (task 50-A).
    expect(store().room!.openings.find((o) => o.id === r.openingId)).toMatchObject(r.to);
  });

  it.each([['another room', 'room-2'], ['another design of the same room', 'room-1']])(
    '%s opened while the room was saved: the product is not fitted there (GENEL-11)',
    async (_name, roomId) => {
      let reply!: (view: RoomView) => void;
      apiMock.mockImplementation((() => new Promise((done) => { reply = done as never; })) as never);
      let out: OpeningResizeResult | undefined;
      const running = latest!(resize()).then((result) => { out = result; });
      await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
      expect(patches()).toHaveLength(1);
      act(() => store().load({ designId: 'other', roomId, name: 'O', version: 5, room: clone(fixture.room), scene: { ...emptyScene(roomId), openings: [] }, products: [] }));
      const { room, scene, past } = store();
      await act(async () => { reply(roomView(resizedRoom(), { updatedAt: 'late' })); await running; });
      expect(out).toMatchObject({ ok: false });
      expect(store().scene!.openings).toEqual([]);
      expect(store().past).toEqual(past);
      if (roomId === 'room-2') expect(store()).toMatchObject({ room, scene, dirty: false });
      expect(client.getQueryData<RoomView>(['room', 'room-1'])?.updatedAt).toBe('late');
    },
  );

  it('an opening already at the `to` size (an earlier PATCH went through): no PATCH, only the product is fitted', async () => {
    const r = resize();
    store().setRoom(resizedRoom(r));
    expect(await run(r)).toEqual({ ok: true, resized: false });
    expect(patches()).toHaveLength(0);
    expect(store().scene!.openings.find((o) => o.openingId === r.openingId)?.productId).toBe(r.productId);
  });

  it('a stale opening (edited since) is refused without a PATCH', async () => {
    const r = resize();
    store().setRoom({ ...store().room!, openings: store().room!.openings.map((o) => (o.id === r.openingId ? { ...o, width: 1.5 } : o)) });
    const scene = store().scene;
    expect(await run(r)).toEqual({ ok: false, message: 'editor.ai.resize.stale' });
    expect(patches()).toHaveLength(0);
    expect(store().scene).toBe(scene);
  });

  it('a change that would raise a new BLOCK in this design is refused before the PATCH', async () => {
    const r = resize();
    // A tall lamp right of the side window: clear of today's frame (x 3.0 .. 4.8), inside the wider one (x 2.9 .. 4.9).
    const lamp = fixture.products.find((p) => (p as { categorySlug?: string }).categorySlug === 'lambader')!;
    const scene: SceneDocument = {
      ...clone(fixture.request.scene),
      items: [
        ...clone(fixture.request.scene.items),
        { id: 'lamp', productId: lamp.id, variantId: null, assetVersion: lamp.asset!.version, position: { x: 5.05, y: 0, z: 0.25 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' },
      ],
    };
    loadFixture(scene);
    expect(store().validation?.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(await run(r)).toEqual({ ok: false, message: 'editor.issues.OPENING_FRAME_COLLISION' });
    expect(patches()).toHaveLength(0);
    expect(store().room!.openings.find((o) => o.id === r.openingId)).toMatchObject(r.from);
    expect(store().scene!.openings.some((o) => o.openingId === r.openingId && o.productId)).toBe(false);
  });

  it('a 409 refreshes the room; the opening still at `from` gives "try again", not "no longer valid"; nothing is fitted', async () => {
    const r = resize();
    apiMock.mockImplementation(async (_path, init) => {
      if ((init as { method?: string } | undefined)?.method === 'PATCH') throw new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'x' });
      return roomView(clone(fixture.room), { updatedAt: '2026-10-30T11:00:00.000Z' });
    });
    expect(await run(r)).toEqual({ ok: false, message: 'editor.ai.resize.retry' });
    expect(patches()).toHaveLength(1);
    expect(client.getQueryData<RoomView>(['room', 'room-1'])?.updatedAt).toBe('2026-10-30T11:00:00.000Z');
    expect(store().scene!.openings.some((o) => o.openingId === r.openingId && o.productId)).toBe(false);
  });

  it('a 409 whose refreshed room changed the opening is "no longer valid"', async () => {
    const r = resize();
    const edited = { ...clone(fixture.room), openings: fixture.room.openings.map((o) => (o.id === r.openingId ? { ...o, width: 1.5 } : o)) };
    apiMock.mockImplementation(async (_path, init) => {
      if ((init as { method?: string } | undefined)?.method === 'PATCH') throw new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'x' });
      return roomView(edited);
    });
    expect(await run(r)).toEqual({ ok: false, message: 'editor.ai.resize.stale' });
  });

  it('a 404 refuses the suggestion and drops the cached room (the card goes away); nothing is fitted', async () => {
    const r = resize();
    apiMock.mockRejectedValue(new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'x' }));
    expect(await run(r)).toEqual({ ok: false, message: 'editor.ai.resize.stale' });
    expect(patches()).toHaveLength(1);
    expect(client.getQueryData(['room', 'room-1'])).toBeUndefined();
    expect(store().scene!.openings.some((o) => o.openingId === r.openingId && o.productId)).toBe(false);
  });

  it('review F1: refused while an opening draft is unconfirmed, with no PATCH', async () => {
    useEditorStore.setState({ draftOpeningId: 'draft-1' });
    expect(await run()).toEqual({ ok: false, message: 'editor.ai.resize.draftOpen' });
    expect(patches()).toHaveLength(0);
    expect(vi.mocked(fetchProductsBatch)).not.toHaveBeenCalled();
  });

  it('review F2: when the editor is locked after the PATCH the result is a failure, and later taps recover without a second PATCH', async () => {
    const r = resize();
    apiMock.mockImplementation(async () => {
      // The user started a new proposal while the PATCH was in flight.
      useEditorStore.setState({ aiPhase: 'pending' });
      return roomView(resizedRoom(), { updatedAt: '2026-10-30T10:05:00.000Z' });
    });
    expect(await run(r)).toEqual({ ok: false, message: 'editor.ai.resize.notFitted' });
    expect(patches()).toHaveLength(1);
    expect(store().scene!.openings.some((o) => o.openingId === r.openingId && o.productId)).toBe(false);
    // Unlocked again: the cached room (now at `to`) differs from the editor's, so the next tap refreshes instead of patching ...
    useEditorStore.setState({ aiPhase: 'idle' });
    apiMock.mockReset();
    apiMock.mockImplementation(async () => roomView(resizedRoom(), { updatedAt: '2026-10-30T10:05:00.000Z' }));
    expect(await run(r)).toEqual({ ok: false, message: 'editor.ai.resize.retry' });
    expect(store().room!.openings.find((o) => o.id === r.openingId)).toMatchObject(r.to);
    // ... and the one after that only fits the product.
    expect(await run(r)).toEqual({ ok: true, resized: false });
    expect(patches()).toHaveLength(0);
    expect(store().scene!.openings.find((o) => o.openingId === r.openingId)?.productId).toBe(r.productId);
  });

  it('security L1: refused (no PATCH) when the cached room differs from the editor room; L1b: refused without a cached updatedAt', async () => {
    const r = resize();
    const other = { ...clone(fixture.room), openings: [...clone(fixture.room.openings), { id: 'door-2', wallIndex: 1, type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE' as const }] };
    client.setQueryData(['room', 'room-1'], roomView(other));
    apiMock.mockImplementation(async () => roomView(other));
    expect(await run(r)).toEqual({ ok: false, message: 'editor.ai.resize.retry' });
    expect(patches()).toHaveLength(0);
    // The refresh brought the other device's door into the editor; nothing of it is lost.
    expect(store().room!.openings.map((o) => o.id)).toContain('door-2');

    loadFixture();
    client.removeQueries({ queryKey: ['room', 'room-1'] });
    expect(await run(r)).toEqual({ ok: false, message: 'editor.ai.resize.retry' });
    expect(patches()).toHaveLength(0);
  });

  it('security L2: a product whose frame no longer matches `to` is refused before the room change', async () => {
    const r = resize();
    vi.mocked(fetchProductsBatch).mockImplementation(async (ids) =>
      fixture.products.filter((p) => ids.includes(p.id)).map((p) => ({ ...clone(p), width: 2.2 })));
    expect(await run(r)).toEqual({ ok: false, message: 'editor.ai.resize.unavailable' });
    expect(patches()).toHaveLength(0);
  });

  it('the TO path also refuses a new BLOCK (no PATCH, nothing fitted)', async () => {
    const r = resize();
    const lamp = fixture.products.find((p) => (p as { categorySlug?: string }).categorySlug === 'lambader')!;
    const scene: SceneDocument = {
      ...clone(fixture.request.scene),
      items: [
        ...clone(fixture.request.scene.items),
        { id: 'lamp', productId: lamp.id, variantId: null, assetVersion: lamp.asset!.version, position: { x: 5.05, y: 0, z: 0.25 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' },
      ],
    };
    loadFixture(scene);
    // The room is already at `to` (an earlier PATCH), and the lamp now stands in the widened frame: refusing keeps the scene as is.
    useEditorStore.setState({ room: resizedRoom(r), validation: null });
    expect(await run(r)).toEqual({ ok: false, message: 'editor.issues.OPENING_FRAME_COLLISION' });
    expect(patches()).toHaveLength(0);
    expect(store().scene!.openings.some((o) => o.openingId === r.openingId && o.productId)).toBe(false);
  });

  it('STRUCTURE_INVALID maps to the editor text; a product no longer offered is refused', async () => {
    apiMock.mockRejectedValue(new ApiError({ statusCode: 400, code: 'STRUCTURE_INVALID', message: 'x' }));
    expect(await run()).toEqual({ ok: false, message: 'editor.structures.blocksOpening' });
    apiMock.mockReset();
    vi.mocked(fetchProductsBatch).mockResolvedValue([]);
    expect(await run()).toEqual({ ok: false, message: 'editor.ai.resize.unavailable' });
    expect(patches()).toHaveLength(0);
  });

  it('is refused while a proposal is pending or in review', async () => {
    useEditorStore.setState({ aiPhase: 'review' });
    expect(await run()).toEqual({ ok: false, message: 'editor.ai.blocked' });
    expect(patches()).toHaveLength(0);
  });
});
