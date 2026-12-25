import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../api/client';
import { toErrorText } from '../lib/errorText';
import { type RoomView, useUpdateRoom } from '../rooms/rooms.api';
import { useEditorStore } from './editor.store';
import { refreshRoom, roomIsOpen, takeRoom } from './refreshRoom';

/**
 * 53-A: saves a column or interior wall dropped after a drag in the 3D view. The drag itself
 * lives in the canvas (RoomShell), which only requests the move; the room PATCH happens here, in
 * the page, like the Kolon & duvar panel's own saves. A failed save puts the structure back and
 * says why for a few seconds.
 *
 * GENEL-11: `load` keeps `structureMove`, so the request is dropped when the page goes: the next page would send it again, to
 * whichever room is open there. An answer ends only the request it belongs to.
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
    const finish = (error?: string) => {
      const store = useEditorStore.getState();
      if (store.structureMove === move) store.finishStructureMove(roomIsOpen(roomId) ? error : null);
    };
    update
      // GENEL-15: the list replaces every column and wall, so a room that was changed elsewhere must refuse it.
      .mutateAsync({ id: roomId, input: { structures: move.structures, baseUpdatedAt: qc.getQueryData<RoomView>(['room', roomId])?.updatedAt } })
      .then((result) => {
        takeRoom(qc, roomId, result);
        finish();
      })
      .catch(async (e: unknown) => {
        if (!isApiError(e) || e.statusCode !== 409) return finish(isApiError(e) ? e.message : t('common.error'));
        await refreshRoom(qc, roomId).catch(() => undefined);
        finish(toErrorText(t, e));
      });
    // Only a new move request starts a save; `update` and `t` are stable enough for this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [move]);
  useEffect(
    () => () => {
      const { structureMove, finishStructureMove } = useEditorStore.getState();
      if (structureMove) finishStructureMove();
    },
    [],
  );

  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => useEditorStore.setState({ structureMoveError: null }), 4000);
    return () => window.clearTimeout(timer);
  }, [error]);

  return error;
}
