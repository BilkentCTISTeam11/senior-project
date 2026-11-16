import { ApiError } from '@keyif/api-client';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { queryClient } from '../api/queryClient';
import { createNamedDesignAndOpen, findLatestDesign, openRoom } from '../rooms/openRoom';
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
 * the 3D view. `openBySpaceId` ignores unknown, foreign and invalid spaces. `action` is the 3D page's intent (P3-3e):
 * `menu` (default, also for older pages) shows the action sheet; `design` opens the room in the editor, asking for the
 * design name first when the room has no design yet (it uses design quota, so cancel creates nothing).
 * P3-6q: `onRoomDismissed(spaceId)` runs when the user leaves the room's action sheet WITHOUT choosing an action (cancel, backdrop, back),
 * once per sheet; the 3D screen tells the page to deselect the room then. `closeSheet()` withdraws the sheet because the PAGE cleared its
 * selection: it never calls `onRoomDismissed` (not even when the native iOS sheet, which cannot be withdrawn, reports its dismissal later).
 */
export function useHomeRoomActions(home: HomeDetail | undefined, options?: { onRoomDismissed?: (spaceId: string) => void }) {
  const { t } = useTranslation();
  const [actions, setActions] = useState<HomeSpaceView | null>(null);
  const [openings, setOpenings] = useState<HomeSpaceView | null>(null);
  const [renaming, setRenaming] = useState<HomeSpaceView | null>(null);
  const [naming, setNaming] = useState<HomeSpaceView | null>(null);
  const guarded = useHomeWriteGuard(home?.id ?? '');
  const dismissed = useRef(options?.onRoomDismissed);
  useEffect(() => { dismissed.current = options?.onRoomDismissed; });
  // The sheet the user could still dismiss; cleared when the page withdraws it, so a late native dismissal reports nothing.
  const dismissable = useRef<HomeSpaceView | null>(null);

  async function designBySpace(space: HomeSpaceView) {
    const room = { id: space.room.id, name: space.room.name };
    try {
      if (await findLatestDesign(room.id)) await openRoom(room);
      else setNaming(space);
    } catch { toast.show(t('common.error')); }
  }
  function openBySpaceId(spaceId: string, action: 'design' | 'menu' = 'menu'): boolean {
    const space = home?.spaces.find((s) => s.id === spaceId);
    if (!space || space.room.invalid) return false;
    if (action === 'design') void designBySpace(space);
    else { dismissable.current = space; setActions(space); }
    return true;
  }
  function closeSheet() {
    dismissable.current = null;
    setActions(null);
  }
  function roomActions(space: HomeSpaceView): Action[] {
    return [
      { label: t('homes.openings'), onPress: () => setOpenings(space) },
      { label: t('homes.openInEditor'), onPress: () => { void openRoom({ id: space.room.id, name: space.room.name }).catch(() => toast.show(t('common.error'))); } },
      { label: t('rooms.rename'), onPress: () => setRenaming(space) },
    ];
  }

  const element = home ? <>
    {actions && <ActionSheet title={actions.room.name} actions={roomActions(actions)} onClose={() => setActions(null)}
      onDismiss={() => { if (dismissable.current !== actions) return; dismissable.current = null; dismissed.current?.(actions.id); }} />}
    {renaming && <NameDialog title={t('rooms.rename')} initial={renaming.room.name} onClose={() => setRenaming(null)}
      onSave={(name) => guarded(async () => { await renameHomeRoom(home.id, renaming.room.id, name); announce(t('homes.renamed', { name })); }, () => setRenaming(null))} />}
    {naming && <NameDialog title={t('homes.designName')} initial={naming.room.name} onClose={() => setNaming(null)}
      onSave={async (name) => {
        try { await createNamedDesignAndOpen({ id: naming.room.id, name: naming.room.name }, name); setNaming(null); }
        catch { toast.show(t('common.error')); }
      }} />}
    {openings && <SavedRoomOpenings homeId={home.id} roomId={openings.room.id} roomName={openings.room.name} spaceId={openings.id} onClose={() => setOpenings(null)} />}
  </> : null;
  return { selectedSpaceId: actions?.id ?? null, openBySpaceId, closeSheet, element };
}
