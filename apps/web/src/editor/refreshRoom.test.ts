import { QueryClient } from '@tanstack/react-query';
import { RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { refreshRoom } from './refreshRoom';
import { useEditorStore } from './editor.store';
vi.mock('../api/client', () => ({ api: vi.fn() }));
it.each([true, false])(
  'refresh keeps the pending opening only when its wall survives: %s',
  async (survives) => {
    const room = RoomDocumentSchema.parse({
      schemaVersion: 1,
      source: 'CAPTURE',
      originClass: 'A',
      ceilingHeight: 3,
      floorPolygon: [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
      ],
    });
    useEditorStore
      .getState()
      .load({
        designId: 'd',
        roomId: 'r',
        name: 'R',
        version: 1,
        room,
        scene: emptyScene('r'),
        products: [],
      });
    const id = useEditorStore.getState().addOpeningDraft(2, 'DOOR');
    const original = useEditorStore.getState().room!.openings[0]!;
    const fresh = {
      id: 'r',
      updatedAt: 'new',
      document: {
        ...room,
        ceilingHeight: 2.8,
        floorPolygon: survives
          ? room.floorPolygon
          : [
              [0, 0],
              [4, 0],
              [0, 4],
            ],
      },
    };
    vi.mocked(api).mockResolvedValue(fresh);
    const qc = new QueryClient();
    expect(await refreshRoom(qc, 'r')).toBe(!survives);
    expect(qc.getQueryData(['room', 'r'])).toBe(fresh);
    expect(useEditorStore.getState().room!.ceilingHeight).toBe(2.8);
    expect(useEditorStore.getState().draftOpeningId).toBe(survives ? id : null);
    expect(useEditorStore.getState().room!.openings).toEqual(survives ? [original] : []);
  },
);

it('a refresh clears opening/structure focus for removed targets, including never-mounted sheets', () => {
  const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 3, floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]] });
  useEditorStore.getState().setActiveOpening('gone'); useEditorStore.getState().setActiveStructure('gone');
  useEditorStore.getState().setRoom(room);
  expect(useEditorStore.getState()).toMatchObject({ activeOpeningId: null, activeStructureId: null });
});
it('other sheets clear focus even when the focused tab never mounted', () => {
  const store = useEditorStore.getState();
  store.setActiveOpening('door'); store.openSheet('structures');
  expect(useEditorStore.getState().activeOpeningId).toBeNull();
  store.setActiveStructure('wall'); store.openSheet('openings');
  expect(useEditorStore.getState().activeStructureId).toBeNull();
  store.setActiveOpening('door'); store.openSheet(null);
  expect(useEditorStore.getState().activeOpeningId).toBeNull();
});
it('a refresh with the same polygon is a no-op for the scene’s curtain rails (P3-2f5)', async () => {
  const window = { id: 'w', wallIndex: 2, type: 'WINDOW' as const, width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' as const };
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 3,
    floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]], openings: [window],
  });
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'R', version: 1, room, scene: emptyScene('r'), products: [] });
  useEditorStore.getState().addCurtainRail('w');
  const rails = useEditorStore.getState().scene!.curtainRails;
  expect(rails).toHaveLength(1);
  vi.mocked(api).mockResolvedValue({ id: 'r', updatedAt: 'new', document: structuredClone(room) });
  await refreshRoom(new QueryClient(), 'r');
  expect(useEditorStore.getState().scene!.curtainRails).toBe(rails);
});

it('P3-6i: a refresh invalidates the room\'s home query (its stairs follow the saved room), and only for a room in a home', async () => {
  const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 3, floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]] });
  const qc = new QueryClient();
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  vi.mocked(api).mockResolvedValue({ id: 'r', homeId: 'h1', spaceId: 's1', updatedAt: 'new', document: room });
  await refreshRoom(qc, 'r');
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
  invalidate.mockClear();
  vi.mocked(api).mockResolvedValue({ id: 'r', homeId: null, spaceId: null, updatedAt: 'new', document: room });
  await refreshRoom(qc, 'r');
  expect(invalidate).not.toHaveBeenCalled();
});
