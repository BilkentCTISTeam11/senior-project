import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../api/client';
import { toErrorText } from '../lib/errorText';
import { type RoomView, useUpdateRoom } from '../rooms/rooms.api';
import { useEditorStore, validateEditorScene } from './editor.store';
import { refreshRoom, takeRoom } from './refreshRoom';
import { newBlockIssues, pocketDoorOnStructure, thickenInteriorWall } from './slidingDoorUi';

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
    const state = useEditorStore.getState();
    const { room, roomId } = state;
    if (!room || !roomId) return { ok: false as const, message: t('common.error') };
    const current = room.structures?.find((s) => s.id === structureId && s.kind === 'WALL');
    if (!current) return { ok: false as const, message: t('editor.openingProducts.thickenFailed') };
    let structures = room.structures ?? [];
    if (mode === 'thicken') {
      const next = thickenInteriorWall(room, structureId, depth);
      if (!next.ok) return { ok: false as const, message: t(next.reason === 'INVALID' ? 'editor.openingProducts.thickenBlocked' : 'editor.openingProducts.thickenFailed') };
      structures = next.structures;
      // The depth is room-level, so the scene is judged on the thickened room first: an item flush to the wall would newly collide with it
      // (`STRUCTURE_COLLISION`, a BLOCK) and every later save would be refused. Nothing is sent then.
      if (state.scene) {
        const judge = (r: typeof room) =>
          validateEditorScene(r, state.scene!, state.products, state.validationBaseline, state.surfaceValidationBaseline, state.customFurnitureBaseline);
        const broken = newBlockIssues(judge(room), judge({ ...room, structures }));
        if (broken.length > 0) {
          const items = new Set(broken.flatMap((i) => i.itemIds ?? []));
          const collision = broken.some((i) => i.code === 'STRUCTURE_COLLISION');
          return {
            ok: false as const,
            message: collision
              ? t('editor.openingProducts.thickenItems', { count: Math.max(1, items.size) })
              : t('editor.openingProducts.thickenIssues'),
          };
        }
      }
    } else {
      // A pocket door in this wall needs the thicker wall: thinning it would leave the door in a wall that cannot take it.
      if (state.scene && pocketDoorOnStructure(room, state.scene, state.products, structureId))
        return { ok: false as const, message: t('editor.openingProducts.restoreNeededByPocket') };
      structures = structures.map((s) => (s.id === structureId ? { ...s, depth } : s));
    }
    try {
      const result = await update.mutateAsync({
        id: roomId,
        input: { structures, baseUpdatedAt: qc.getQueryData<RoomView>(['room', roomId])?.updatedAt },
      });
      // Another room is open by now: the caller must not go on (the picker would fit the door there). There is nobody to tell.
      if (takeRoom(qc, roomId, result) === 'elsewhere') return { ok: false as const, message: '' };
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
