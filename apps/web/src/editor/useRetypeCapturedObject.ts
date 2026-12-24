import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, isApiError } from '../api/client';
import { showToast } from '../components/ui/Toast';
import { toErrorText } from '../lib/errorText';
import type { RoomView } from '../rooms/rooms.api';
import { useEditorStore } from './editor.store';
import { replaceRoom } from './replaceRoom';

/** A room mutation deliberately stays outside design undo/redo. (GENEL-08: replaces the unused copy in `editor.api.ts`.) */
export function useRetypeCapturedObject(roomId: string) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const apply = (view: RoomView) => {
    qc.setQueryData(['room', roomId], view);
    if (useEditorStore.getState().roomId === roomId) replaceRoom(view.document);
  };
  return useMutation({
    mutationFn: ({ objectId, category }: { objectId: string; category: string }) =>
      api<RoomView>(`/rooms/${roomId}/captured-objects/${objectId}`, { method: 'PATCH', body: { category } }),
    onSuccess: apply,
    onError: async (error) => {
      if (isApiError(error) && error.statusCode === 409) {
        try {
          apply(await api<RoomView>(`/rooms/${roomId}`));
        } catch {
          // Keep one localized toast for the original conflict, even if reload fails.
        }
      }
      showToast(toErrorText(t, error));
    },
  });
}
