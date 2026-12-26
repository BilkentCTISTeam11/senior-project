import { remapWallSpans, validateOpeningResize, validateStructureOpenings, wallsOf, type WallSpanRemap } from '@keyif/scene-engine';
import type { RoomDocument, RoomOpening, StructureOpening } from '@keyif/scene-schema';
import i18n from 'i18next'; // the instance `src/i18n` sets up; importing that module would set it up again in tests
import { showToast } from '../components/ui/Toast';
import { useEditorStore } from './editor.store';
import { pointsAfterRoomEdit } from './electrical/electricalRoomEdit';

export interface ReplaceRoomOptions {
  /** Passed on to `setRoom` (a rectangle resize); an unconfirmed door/window follows it too. */
  wallSpanRemap?: WallSpanRemap;
  /** The caller knows the room has the same corners in the same order (it only moved them), so wall numbers still hold. */
  sameCorners?: boolean;
}

const openingsOf = (room: RoomDocument): (RoomOpening | StructureOpening)[] => [...room.openings, ...(room.structureOpenings ?? [])];

type DraftState = Pick<ReturnType<typeof useEditorStore.getState>, 'room' | 'draftOpeningId'>;

/** The unconfirmed door/window, when there really is one in the room. */
export function openingDraftOf({ room, draftOpeningId }: DraftState): RoomOpening | StructureOpening | undefined {
  if (!room || draftOpeningId === null) return undefined;
  return openingsOf(room).find((o) => o.id === draftOpeningId);
}
export const hasOpeningDraft = (state: DraftState): boolean => openingDraftOf(state) !== undefined;

/**
 * The number the draft's outer wall has in the next room, or -1. An unchanged wall is found even when another one was removed
 * or reordered. A pure resize keeps the numbers only when every wall keeps its direction.
 */
function wallIndexIn(previous: RoomDocument, next: RoomDocument, wallIndex: number): number {
  const from = previous.floorPolygon;
  const to = next.floorPolygon;
  const edge = (polygon: RoomDocument['floorPolygon'], i: number) => JSON.stringify([polygon[i], polygon[(i + 1) % polygon.length]]);
  const exact = to.findIndex((_, i) => edge(to, i) === edge(from, wallIndex));
  if (exact >= 0) return exact;
  const oldWalls = wallsOf(from);
  const newWalls = wallsOf(to);
  const resized =
    oldWalls.length === newWalls.length &&
    oldWalls.every((wall, i) => Math.abs(wall.dir[0] - newWalls[i]!.dir[0]) < 1e-6 && Math.abs(wall.dir[1] - newWalls[i]!.dir[1]) < 1e-6);
  return resized ? wallIndex : -1;
}

/** The next room with the draft in it, or `null` when its wall is gone or cannot take it any more (the engine's own rules). */
function withDraft(previous: RoomDocument, next: RoomDocument, draft: RoomOpening | StructureOpening, options: ReplaceRoomOptions): RoomDocument | null {
  if ('structureId' in draft) {
    const room = { ...next, structureOpenings: [...(next.structureOpenings ?? []), draft] };
    return validateStructureOpenings(room).some((issue) => issue.openingId === draft.id) ? null : room;
  }
  const remap = options.wallSpanRemap;
  const placed = remap ? remapWallSpans(remap.from, remap.to, [draft])[0]! : draft;
  const wallIndex = options.sameCorners ? placed.wallIndex : wallIndexIn(previous, next, placed.wallIndex);
  const wall = wallsOf(next.floorPolygon)[wallIndex];
  if (!wall) return null;
  const problem = validateOpeningResize({
    ...placed,
    wallLength: wall.length,
    ceilingHeight: next.ceilingHeight,
    siblings: next.openings.filter((o) => o.wallIndex === wallIndex),
  });
  return problem ? null : { ...next, openings: [...next.openings, { ...placed, wallIndex }] };
}

/**
 * True when the next room has a new opening equal to the draft in place, type, size and swing: the draft was saved after all
 * (the answer to "Onayla" was lost). Stricter than `confirmOpeningDraft`: another window above or below the draft is not it,
 * and neither is the saved copy of a draft that was changed since.
 */
function hasSavedCopy(previous: RoomDocument, next: RoomDocument, draft: RoomOpening | StructureOpening): boolean {
  const known = new Set(openingsOf(previous).map((o) => o.id));
  const host = (o: RoomOpening | StructureOpening) => ('structureId' in o ? o.structureId : o.wallIndex);
  return openingsOf(next).some(
    (o) =>
      !known.has(o.id) && host(o) === host(draft) && o.type === draft.type &&
      o.swing === draft.swing && (['offset', 'width', 'height', 'sillHeight'] as const).every((k) => Math.abs(o[k] - draft[k]) < 1e-6),
  );
}

/** What became of the unconfirmed door/window: `none` = there was none, `confirmed` = the server had already saved it. */
export type DraftOutcome = 'none' | 'kept' | 'confirmed' | 'dropped';

/**
 * GENEL-08: the one way a room from the server gets into the editor. The server does not know an unconfirmed door/window, so
 * a bare `setRoom` would drop it and leave its id behind, which locked "+ Ekle". Here it stays, still unconfirmed, while its
 * wall can take it; otherwise it is cancelled and a toast (above every panel) says so. Called through `takeRoom` (refreshRoom.ts).
 */
export function replaceRoom(document: RoomDocument, options: ReplaceRoomOptions = {}): DraftOutcome {
  const store = useEditorStore.getState();
  const draft = openingDraftOf(store);
  if (draft && store.room && !options.wallSpanRemap && hasSavedCopy(store.room, document, draft)) {
    store.confirmOpeningDraft(document);
    return hasOpeningDraft(useEditorStore.getState()) ? 'kept' : 'confirmed';
  }
  const { drifted, lost } = pointsAfterRoomEdit(store, document);
  const kept = draft && store.room ? withDraft(store.room, document, draft, options) : null;
  if (!kept && store.draftOpeningId !== null) store.cancelOpeningDraft();
  const next = kept ?? document;
  store.setRoom(next, options.wallSpanRemap ? { wallSpanRemap: options.wallSpanRemap } : undefined);
  // The store takes no room while an AI request runs.
  const taken = useEditorStore.getState().room === next;
  if (taken && drifted > 0) showToast(i18n.t('editor.electrical.drifted', { count: drifted }), 8000);
  if (taken && lost > 0) showToast(i18n.t('editor.electrical.lostNow', { count: lost }), 8000);
  if (!draft) return 'none';
  // Asked of the store, not of `kept`: while an AI request runs the store refuses both calls and the draft is still there.
  if (hasOpeningDraft(useEditorStore.getState())) return 'kept';
  showToast(i18n.t('editor.draftOpeningCancelled'), 6000);
  return 'dropped';
}

/** Opens the "Kapı & pencere" panel at the unconfirmed door/window, if there is one: a second one would orphan the first. */
export function showOpeningDraft(): boolean {
  const draft = openingDraftOf(useEditorStore.getState());
  if (!draft) return false;
  useEditorStore.getState().openSheet('openings');
  useEditorStore.getState().setActiveOpening(draft.id);
  useEditorStore.setState({ openingPickFailed: false });
  return true;
}
