import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../api/client';
import { toErrorText } from '../../lib/errorText';
import { type RoomView, useUpdateRoom } from '../../rooms/rooms.api';
import { useEditorStore } from '../editor.store';
import { refreshRoom, takeRoom } from '../refreshRoom';

export type SetWallThickness = (
  wallId: string,
  thickness: number | null,
) => Promise<{ ok: true; previous: number | null } | { ok: false; message: string }>;

/**
 * LV-8k: sets (metres) or clears (`null`) one wall's thickness by `PATCH /rooms/:id` with `wallThickness` only (the room, not the design layer: the wall
 * panel field edits the facts of the room, like the interior wall depth does). Resolves with the value before the change (`null` = the default), or with
 * the reason in the user's words; the room in the store and the query cache follow the server's answer.
 */
export function useSetWallThickness(): { set: SetWallThickness; pending: boolean } {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const update = useUpdateRoom();

  const set: SetWallThickness = async (wallId, thickness) => {
    const { room, roomId } = useEditorStore.getState();
    if (!room || !roomId) return { ok: false, message: t('common.error') };
    const index = room.walls?.findIndex((w) => w.id === wallId) ?? -1;
    if (index < 0) return { ok: false, message: t('editor.wallThickness.err.UNKNOWN_WALL') };
    const stored = room.walls![index]!.thickness;
    try {
      const result = await update.mutateAsync({
        id: roomId,
        input: { wallThickness: [{ wallId, thickness }], baseUpdatedAt: qc.getQueryData<RoomView>(['room', roomId])?.updatedAt },
      });
      // Another room is open by now: no "saved" line and no "Geri al" there.
      if (takeRoom(qc, roomId, result) === 'elsewhere') return { ok: false, message: '' };
      return { ok: true, previous: typeof stored === 'number' ? stored : null };
    } catch (e) {
      if (isApiError(e) && e.statusCode === 409) {
        try {
          await refreshRoom(qc, roomId);
        } catch {
          /* the message below says to reload */
        }
        return { ok: false, message: `${t('apiErrors.CONFLICT')} ${t('editor.conflictReloadHint')}` };
      }
      if (isApiError(e) && e.code === 'WALL_THICKNESS_INVALID') {
        const reason = (e.details as { reason?: unknown } | undefined)?.reason;
        if (typeof reason === 'string') return { ok: false, message: t(`editor.wallThickness.err.${reason}`, { defaultValue: t('editor.wallThickness.err.GENERIC') }) };
      }
      if (isApiError(e) && e.code === 'FEATURE_DISABLED') return { ok: false, message: t('editor.wallThickness.err.FEATURE_DISABLED') };
      return { ok: false, message: toErrorText(t, e) };
    }
  };
  return { set, pending: update.isPending };
}
