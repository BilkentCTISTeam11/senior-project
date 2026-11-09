import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../api/client';
import { toErrorText } from '../lib/errorText';
import { type RoomView, useUpdateRoom } from '../rooms/rooms.api';
import { useEditorStore } from './editor.store';
import { refreshRoom } from './refreshRoom';
import { thickenInteriorWall } from './slidingDoorUi';

export type SetWallDepth = (structureId: string, depth: number) => Promise<{ ok: true; previous: number } | { ok: false; message: string }>;

/**
 * CV2-16g1b-1b-UI (spec section 11.3): sets one interior wall's depth by `PATCH /rooms/:id` (`structures` only), the way the "Kolon & duvar"
 * panel saves it, after the same `validateStructures` check. Thickening checks the wall can take it (`thickenInteriorWall`); the restore
 * path (`restore`) puts a saved depth back without that rule. An outer wall is never a structure, so it cannot be named here. Resolves
 * with the previous depth, or with the reason in the user's words; the room in the store and the query cache follow the server's answer.
 */
export function useSetInteriorWallDepth(): { thicken: SetWallDepth; restore: SetWallDepth; pending: boolean } {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const update = useUpdateRoom();

  const save = async (structureId: string, depth: number, mode: 'thicken' | 'restore') => {
    const { room, roomId } = useEditorStore.getState();
    if (!room || !roomId) return { ok: false as const, message: t('common.error') };
    const current = room.structures?.find((s) => s.id === structureId && s.kind === 'WALL');
    if (!current) return { ok: false as const, message: t('editor.openingProducts.thickenFailed') };
    let structures = room.structures ?? [];
    if (mode === 'thicken') {
      const next = thickenInteriorWall(room, structureId, depth);
      if (!next.ok) return { ok: false as const, message: t(next.reason === 'INVALID' ? 'editor.openingProducts.thickenBlocked' : 'editor.openingProducts.thickenFailed') };
      structures = next.structures;
    } else {
      structures = structures.map((s) => (s.id === structureId ? { ...s, depth } : s));
    }
    try {
      const result = await update.mutateAsync({
        id: roomId,
        input: { structures, baseUpdatedAt: qc.getQueryData<RoomView>(['room', roomId])?.updatedAt },
      });
      qc.setQueryData(['room', roomId], result);
      useEditorStore.getState().setRoom(result.document);
      return { ok: true as const, previous: current.depth };
    } catch (e) {
      if (isApiError(e) && e.statusCode === 409) {
        try {
          await refreshRoom(qc, roomId);
        } catch {
          /* the message below says to reload */
        }
        return { ok: false as const, message: `${t('apiErrors.CONFLICT')} ${t('editor.conflictReloadHint')}` };
      }
      const blocked = isApiError(e) && (e.code === 'STRUCTURE_INVALID' || e.code === 'STRUCTURE_OPENING_INVALID');
      return { ok: false as const, message: blocked ? t('editor.openingProducts.thickenBlocked') : toErrorText(t, e) };
    }
  };

  return {
    thicken: (id, depth) => save(id, depth, 'thicken'),
    restore: (id, depth) => save(id, depth, 'restore'),
    pending: update.isPending,
  };
}
