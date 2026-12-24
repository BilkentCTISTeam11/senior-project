import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from './editor.store';
import { openingFitContext } from './newRoomDefaults';
import { finishOpeningMove, openingProblem, openingProblemKey, resetOpeningMove, useOpeningMove } from './openingMove';
import { allOpeningsOf, useOpeningsPersist } from './useOpeningsPersist';

/** The openings panel shows a refusal in the opening's card; a phone sheet lowered to its smallest height does not show the card. */
function cardVisible(): boolean {
  const { sheet, sheetSnap } = useEditorStore.getState();
  return sheet === 'openings' && (sheetSnap !== 'small' || window.matchMedia?.('(min-width: 768px)').matches === true);
}

/**
 * GENEL-11: saves a door/window dropped after a drag in the 3D view, as `useStructureMovePersister` does for a column. The drag only
 * asks for it (`openingMove`). A place the engine refuses is never sent; then, and when the save fails, the opening goes back and
 * the reason is shown. An unconfirmed door/window stays out of the request and stays a draft (GENEL-08).
 */
export function useOpeningMovePersister() {
  const { t } = useTranslation();
  const { persist } = useOpeningsPersist();
  const request = useOpeningMove((s) => s.request);
  useEffect(() => {
    if (!request) return;
    const refuse = (message: string) => {
      const inCard = cardVisible();
      if (finishOpeningMove(request, inCard ? { id: request.id, message } : null) && !inCard) useEditorStore.setState({ shellActionError: message });
    };
    // The room as it is now, not as it was when the drag began: another save may have answered meanwhile.
    const { room } = useEditorStore.getState();
    const opening = allOpeningsOf(room).find((o) => o.id === request.id);
    if (!room || !opening) return void finishOpeningMove(request);
    const moved = { ...opening, offset: request.offset, sillHeight: request.sillHeight };
    const problem = openingProblem(room, moved, openingFitContext(room, moved));
    if (problem) return refuse(t(openingProblemKey(problem, false)));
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
