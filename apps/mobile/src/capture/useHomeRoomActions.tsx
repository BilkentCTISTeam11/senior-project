import { ApiError } from '@keyif/api-client';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { queryClient } from '../api/queryClient';
import { openRoom } from '../rooms/openRoom';
import { ActionSheet, NameDialog, type Action } from '../rooms/RoomDialogs';
import { announce } from '../ui/announce';
import { toast } from '../ui';
import { homeKey, renameHomeRoom, type HomeDetail, type HomeSpaceView } from './homeCapture.api';
import { SavedRoomOpenings } from './SavedRoomOpenings';

/** A 409 (HOME_CHANGED) reloads the home and asks to try again; any other failure is a generic error. */
export function useHomeWriteGuard(homeId: string) {
  const { t } = useTranslation();
  return async function guarded(work: () => Promise<void>, close: () => void) {
    try { await work(); close(); }
    catch (error) {
      if (error instanceof ApiError && error.statusCode === 409) {
        close();
        await queryClient.invalidateQueries({ queryKey: homeKey(homeId) });
        toast.show(t('homes.changed'));
      } else toast.show(t('common.error'));
    }
  };
}

/**
 * The room action list of a saved home (openings and walls, open in editor, rename), shared by the home screen and
 * the 3D view. `openBySpaceId` ignores unknown, foreign and invalid spaces.
 */
export function useHomeRoomActions(home: HomeDetail | undefined) {
  const { t } = useTranslation();
  const [actions, setActions] = useState<HomeSpaceView | null>(null);
  const [openings, setOpenings] = useState<HomeSpaceView | null>(null);
  const [renaming, setRenaming] = useState<HomeSpaceView | null>(null);
  const guarded = useHomeWriteGuard(home?.id ?? '');

  function openBySpaceId(spaceId: string): boolean {
    const space = home?.spaces.find((s) => s.id === spaceId);
    if (!space || space.room.invalid) return false;
    setActions(space);
    return true;
  }
  function roomActions(space: HomeSpaceView): Action[] {
    return [
      { label: t('homes.openings'), onPress: () => setOpenings(space) },
      { label: t('homes.openInEditor'), onPress: () => { void openRoom({ id: space.room.id, name: space.room.name }).catch(() => toast.show(t('common.error'))); } },
      { label: t('rooms.rename'), onPress: () => setRenaming(space) },
    ];
  }

  const element = home ? <>
    {actions && <ActionSheet title={actions.room.name} actions={roomActions(actions)} onClose={() => setActions(null)} />}
    {renaming && <NameDialog title={t('rooms.rename')} initial={renaming.room.name} onClose={() => setRenaming(null)}
      onSave={(name) => guarded(async () => { await renameHomeRoom(home.id, renaming.room.id, name); announce(t('homes.renamed', { name })); }, () => setRenaming(null))} />}
    {openings && <SavedRoomOpenings homeId={home.id} roomId={openings.room.id} roomName={openings.room.name} spaceId={openings.id} onClose={() => setOpenings(null)} />}
  </> : null;
  return { selectedSpaceId: actions?.id ?? null, openBySpaceId, element };
}
