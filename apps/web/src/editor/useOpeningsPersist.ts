import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { type TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { type RoomOpening, type SceneDocument, type StructureOpening, type SwingDirection } from '@keyif/scene-schema';
import { api, isApiError } from '../api/client';
import { toErrorText } from '../lib/errorText';
import { type RoomView, useUpdateRoom } from '../rooms/rooms.api';
import { sceneCapabilityHeaders, type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { checkDesignVersion } from './conflict/versionCheck';
import { openingAboveCeilingText } from './issues';
import { toOpeningInput, toStructureOpeningInput } from './openingInput';
import { openingSaveStarted } from './openingMove';
import { refreshRoom, roomIsOpen, takeRoom } from './refreshRoom';
import { openingDraftOf } from './replaceRoom';
import { focusEditorMenu } from './capturedAccessibility';
import { shellLabel } from './shellSelection';
import { useOpeningMovePersister } from './useOpeningMovePersister';

/** A door/window in an outer wall, or in an interior wall (task 50-E). */
export type AnyOpening = RoomOpening | StructureOpening;
export const inInteriorWall = (o: AnyOpening): o is StructureOpening => 'structureId' in o;
export const inOuterWall = (o: AnyOpening): o is RoomOpening => !inInteriorWall(o);

/**
 * CV2-16d0b: a PATCH that moved a window also rewrote the room's designs on the server (rails and curtains followed it, and the
 * editor's `setRoom` did the same locally). When the open design is one of them the editor takes the new version only, so its next save
 * does not conflict; unsaved edits stay and are saved on top (GENEL-15: before, a window moved with unsaved work was a conflict with
 * oneself). `adoptDesignVersion` refuses any version but the next one: then another device saved in between and the save must conflict.
 */
function adoptReturnedVersion(result: Pick<RoomView, 'designVersions'>): void {
  const designId = useEditorStore.getState().designId;
  const returned = result.designVersions?.find((d) => d.id === designId);
  if (returned) useEditorStore.getState().adoptDesignVersion(returned.version);
}

/** Every door/window of the room as the store holds it now. */
export const allOpeningsOf = (room: { openings: RoomOpening[]; structureOpenings?: StructureOpening[] } | null) =>
  room ? [...room.openings, ...(room.structureOpenings ?? [])] : [];

/**
 * The one way a door/window list is saved: `PATCH /rooms/:id` with every opening, shared by the "Kapı & pencere" cards
 * and (task 58-C) the shell toolbar and the Delete key. Resolves false after calling `report` with the reason.
 *
 * `draft: 'confirm'` (the cards) sends a draft at its latest position and confirms it. `draft: 'keep'` (the toolbar)
 * never sends an unconfirmed draft: it is left out of the request and kept, still a draft, in the local room.
 *
 * GENEL-11: when another room was opened meanwhile, the answer only updates the cache and `report` is not called: the message
 * would be read as one about the room on the screen.
 */
export function useOpeningsPersist() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const update = useUpdateRoom();
  const persist = async (
    openings: AnyOpening[],
    report: (message: string) => void,
    options: { draft: 'confirm' | 'keep' } = { draft: 'confirm' },
  ): Promise<boolean> => {
    const roomId = useEditorStore.getState().roomId;
    if (!roomId) {
      report(t('common.error'));
      return false;
    }
    const onError = (message: string) => {
      if (roomIsOpen(roomId)) report(message);
    };
    const saved = openingSaveStarted();
    try {
      // A drag can update the Zustand room before this panel's render catches up. The current
      // draft is authoritative, including its last offset and any locally edited dimensions.
      const draft = openingDraftOf(useEditorStore.getState());
      const keep = options.draft === 'keep';
      const latestOpenings = keep
        ? openings.filter((o) => o.id !== draft?.id)
        : openings.map((o) => (o.id === draft?.id ? draft : o));
      const result = await update.mutateAsync({
        id: roomId,
        input: {
          openings: latestOpenings.filter(inOuterWall).map(toOpeningInput),
          structureOpenings: latestOpenings.filter(inInteriorWall).map(toStructureOpeningInput),
          baseUpdatedAt: qc.getQueryData<RoomView>(['room', roomId])?.updatedAt,
        },
      });
      const now = useEditorStore.getState();
      // `now`: the draft can be gone by the time it is saved (another room save took its wall); the saved room is taken then.
      if (draft && !keep && openingDraftOf(now)?.id === draft.id) {
        qc.setQueryData(['room', roomId], result);
        now.confirmOpeningDraft(result.document);
      } else takeRoom(qc, roomId, result);
      adoptReturnedVersion(result);
      return true;
    } catch (e) {
      // ROOM_DESIGNS_CHANGED is a routine race (the room itself did not change): no reload, so the user's draft door survives.
      if (isApiError(e) && e.statusCode === 409 && e.code !== 'ROOM_DESIGNS_CHANGED') {
        try {
          // The draft had been saved by an earlier press whose answer was lost: this press has nothing left to do.
          if ((await refreshRoom(qc, roomId)) === 'confirmed' && options.draft === 'confirm') return true;
        } catch {
          onError(`${t('apiErrors.CONFLICT')} ${t('editor.conflictReloadHint')}`);
          return false;
        }
        onError(toErrorText(t, e));
        return false;
      }
      onError(
        !isApiError(e)
          ? t('common.error')
          : e.code === 'ROOM_TOO_MANY_DESIGNS' || e.code === 'ROOM_DESIGNS_CHANGED' // CV2-16d0b: the fan-out to the room's designs
            ? toErrorText(t, e)
            : e.code === 'STRUCTURE_INVALID' // the door/window would sit behind a column or wall (task 40)
            ? t('editor.structures.blocksOpening')
            : e.code === 'STRUCTURE_OPENING_INVALID' // task 50-E: junction, fit or overlap in an interior wall
              ? t('editor.structureOpeningInvalid')
              : e.code === 'OPENING_ABOVE_CEILING' // task 61-H: a door/window taller than the room's ceiling
                ? openingAboveCeilingText(t, e.details)
                : e.message,
      );
      return false;
    } finally {
      saved();
    }
  };
  return { persist, pending: update.isPending };
}

/**
 * Task 58-C (S9): removes the door/window asked for by the shell toolbar's "Kaldır" or the Delete key, through the
 * card's own remove path (no confirmation there either). A failure is shown for a few seconds.
 */
export function useOpeningRemovePersister() {
  const { t } = useTranslation();
  // GENEL-11: the drop of a dragged door/window. Mounted from here because both share this error line, and `EditorShell` is being
  // changed by the Pro branch.
  useOpeningMovePersister();
  const { persist } = useOpeningsPersist();
  const request = useEditorStore((s) => s.openingRemoveRequest);
  const error = useEditorStore((s) => s.shellActionError);
  useEffect(() => {
    if (!request) return;
    const { room, finishRemoveOpening } = useEditorStore.getState();
    const name = shellLabel(t, room, { kind: 'opening', id: request });
    let failure: string | null = null;
    void persist(
      allOpeningsOf(room).filter((o) => o.id !== request),
      (message) => {
        failure = message;
      },
      { draft: 'keep' },
    ).then((ok) => {
      if (useEditorStore.getState().openingRemoveRequest !== request) return; // the page was left: nothing to say or focus here
      finishRemoveOpening(failure);
      if (!ok) return;
      // The toolbar (and its focused button) went with the opening: focus a stable control and say what happened.
      useEditorStore.getState().announceShell('editor.shell.removed', name);
      focusEditorMenu();
    });
    // Only a new request starts a save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
  // The page goes: the next one would send the same removal again.
  useEffect(() => () => useEditorStore.setState({ openingRemoveRequest: null }), []);
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => useEditorStore.setState({ shellActionError: null }), 4000);
    return () => window.clearTimeout(timer);
  }, [error]);
  return error;
}

/** CV2-16d0c: what picking a product changes on its opening (metres); the `effectiveFit` patch. */
export interface OpeningProductPatch {
  width: number;
  height: number;
  offset: number;
  sillHeight: number;
  swing?: SwingDirection;
}

/** Why a pick failed, in the user's words. A transport or server failure changed nothing (the pick is one transaction). */
export function openingPickErrorText(t: TFunction, e: unknown): string {
  if (!isApiError(e) || e.statusCode >= 500) return t('editor.openingProducts.pickFailed');
  if (e.code === 'OPENING_ABOVE_CEILING') return openingAboveCeilingText(t, e.details);
  if (e.code === 'OPENING_PRODUCT_INVALID') return t('editor.openingProducts.invalid');
  if (e.code === 'VERSION_CONFLICT' || e.code === 'ROOM_CHANGED') return `${toErrorText(t, e)} ${t('editor.conflictReloadHint')}`;
  return toErrorText(t, e);
}

/**
 * CV2-16d0c (spec §2.5 item 4): fits a door/window product into an opening with one call, `POST /designs/:id/opening-product`: the
 * opening patch, the fan-out to the room's designs and the product land together on the server or not at all. On success the editor
 * takes the room, applies the same change to its own scene (so undo works as for any edit) and, when it had no unsaved edit of its own,
 * takes the server's design as saved (no pointless autosave); with unsaved edits it keeps them and only adopts the new version.
 */
export function useApplyOpeningProduct() {
  const qc = useQueryClient();
  return async (input: {
    openingId: string;
    product: EditorProduct | null;
    patch?: OpeningProductPatch | null;
    /** CV2-19 C: false applies the scene change outside undo history (the default doors of a new room). */
    history?: boolean;
  }): Promise<void> => {
    const started = useEditorStore.getState();
    const { designId, roomId } = started;
    if (!designId || !roomId) throw new Error('no design');
    const saved = openingSaveStarted();
    const result = await api<{ design: { version: number; scene: SceneDocument }; room: RoomView }>(`/designs/${designId}/opening-product`, {
      method: 'POST',
      headers: sceneCapabilityHeaders(),
      body: {
        openingId: input.openingId,
        productId: input.product?.id ?? null,
        baseVersion: started.version,
        baseUpdatedAt: qc.getQueryData<RoomView>(['room', roomId])?.updatedAt,
        ...(input.product && input.patch ? { patch: input.patch } : {}),
      },
    }).catch((e: unknown) => {
      // GENEL-15: the design or its room was saved elsewhere: the editor looks at it as soon as this save has ended.
      if (isApiError(e) && (e.code === 'VERSION_CONFLICT' || e.code === 'ROOM_CHANGED')) setTimeout(checkDesignVersion);
      throw e;
    }).finally(saved);
    qc.setQueryData(['room', roomId], result.room);
    qc.setQueryData(['design', designId], (previous: object | undefined) => ({ ...previous, ...result.design }));
    void qc.invalidateQueries({ queryKey: ['rooms'] });
    const store = useEditorStore.getState();
    // CV2-19 C: the editor moved to another design or room (unmount, switch) while the call ran: the cache above is updated, the store is not.
    if (store.designId !== designId || store.roomId !== roomId) return;
    // The same room and product change, locally. A door/window still being placed stays a draft.
    takeRoom(qc, roomId, result.room);
    if (input.product) useEditorStore.getState().addProducts([input.product]);
    const fitted = input.product ? { productId: input.product.id } : null;
    if (input.history === false) useEditorStore.getState().setOpeningProductQuiet(input.openingId, fitted);
    else useEditorStore.getState().setOpeningProduct(input.openingId, fitted);
    const now = useEditorStore.getState();
    const untouched = !started.dirty && now.designId === started.designId && now.version === started.version;
    if (untouched && now.scene)
      now.markSaved(result.design.version, result.design.scene, { scene: now.scene, name: now.name });
    else now.adoptDesignVersion(result.design.version);
  };
}
