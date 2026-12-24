import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../api/client';
import { useUpdateRoom } from '../rooms/rooms.api';
import { useEditorStore } from './editor.store';
import { replaceRoom } from './replaceRoom';

/**
 * 53-A: saves a column or interior wall dropped after a drag in the 3D view. The drag itself
 * lives in the canvas (RoomShell), which only requests the move; the room PATCH happens here, in
 * the page, like the Kolon & duvar panel's own saves. A failed save puts the structure back and
 * says why for a few seconds.
 */
export function useStructureMovePersister() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const update = useUpdateRoom();
  const move = useEditorStore((s) => s.structureMove);
  const roomId = useEditorStore((s) => s.roomId);
  const error = useEditorStore((s) => s.structureMoveError);

  useEffect(() => {
    if (!move || !roomId) return;
    const { finishStructureMove } = useEditorStore.getState();
    update
      .mutateAsync({ id: roomId, input: { structures: move.structures } })
      .then((result) => {
        qc.setQueryData(['room', roomId], result);
        replaceRoom(result.document);
        finishStructureMove();
      })
      .catch((e: unknown) => finishStructureMove(isApiError(e) ? e.message : t('common.error')));
    // Only a new move request starts a save; `update` and `t` are stable enough for this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [move]);

  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => useEditorStore.setState({ structureMoveError: null }), 4000);
    return () => window.clearTimeout(timer);
  }, [error]);

  return error;
}
