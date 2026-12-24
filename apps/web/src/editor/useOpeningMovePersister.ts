import { useEffect } from 'react';
import { validateOpeningResize } from '@keyif/scene-engine';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from './editor.store';
import { openingFitContext } from './newRoomDefaults';
import { finishOpeningMove, movedOpening, openingCardVisible, openingProblem, openingProblemKey, resetOpeningMove, useOpeningMove } from './openingMove';
import { allOpeningsOf, useOpeningsPersist } from './useOpeningsPersist';

/**
 * GENEL-11: saves a door/window dropped after a drag in the 3D view, as `useStructureMovePersister` does for a column. The drag only
 * asks for it (`openingMove`). A place the engine refuses is never sent; then, and when the save fails, the opening goes back and
 * the reason is shown. An unconfirmed door/window stays out of the request and stays a draft (GENEL-08).
 * GENEL-14: a dragged edge is saved the same way; the edge of the unconfirmed one itself changes it here, as its card does.
 */
export function useOpeningMovePersister() {
  const { t } = useTranslation();
  const { persist } = useOpeningsPersist();
  const request = useOpeningMove((s) => s.request);
  useEffect(() => {
    if (!request) return;
    const refuse = (message: string) => {
      const inCard = openingCardVisible(useEditorStore.getState());
      if (finishOpeningMove(request, inCard ? { id: request.id, message } : null) && !inCard) useEditorStore.setState({ shellActionError: message });
    };
    // The room as it is now, not as it was when the drag began: another save may have answered meanwhile.
    const { room, draftOpeningId, resizeOpeningDraft, moveOpeningDraft } = useEditorStore.getState();
    const opening = allOpeningsOf(room).find((o) => o.id === request.id);
    if (!room || !opening) return void finishOpeningMove(request);
    const moved = movedOpening(opening, request);
    const fit = openingFitContext(room, moved);
    const isDraft = moved.id === draftOpeningId;
    // An unconfirmed one may still stand in front of a column; "Onayla" says so.
    const problem = isDraft ? validateOpeningResize({ ...moved, ...fit }) : openingProblem(room, moved, fit);
    if (problem) return refuse(t(openingProblemKey(problem, request.edge !== undefined)));
    if (isDraft) {
      resizeOpeningDraft({ width: moved.width, height: moved.height, sillHeight: moved.sillHeight });
      moveOpeningDraft(moved.offset);
      return void finishOpeningMove(request);
    }
    let failure: string | null = null;
    void persist(
      allOpeningsOf(room).map((o) => (o.id === moved.id ? moved : o)),
      (message) => {
        failure = message;
      },
      { draft: 'keep' },
    ).then((ok) => (ok ? void finishOpeningMove(request) : refuse(failure ?? t('common.error'))));
    // Only a new drop starts a save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
  useEffect(() => resetOpeningMove, []);
}
