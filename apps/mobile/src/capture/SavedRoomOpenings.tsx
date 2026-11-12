import { useEffect } from 'react';
import { Modal, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors } from '../theme';
import { announce } from '../ui/announce';
import { AppBar, Spinner, toast } from '../ui';
import { connectedOpeningIds } from './homeReview';
import { useHome } from './homeCapture.api';
import { HomeRoomOpenings } from './HomeRoomOpenings';

const NO_PLACED: ReadonlySet<string> = new Set();

/**
 * P3-2e R5: the "Açıklıklar ve duvarlar" sheet of a saved room, with no capture ledger. It loads the home, and mounts
 * `HomeRoomOpenings` with the room's linked openings. `placedSpaceIds` is an empty set (not `undefined`, which would
 * count every space as placed), so no neighbour-door hints or width-mismatch buttons appear (R1). Without a `spaceId`
 * the sheet is read-only.
 */
export function SavedRoomOpenings({ homeId, roomId, roomName, spaceId, onClose }: {
  homeId: string;
  roomId: string;
  roomName: string;
  spaceId?: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const home = useHome(homeId);
  useEffect(() => {
    if (home.isError && !home.data) { toast.show(t('common.error')); onClose(); }
  }, [home.isError, home.data, onClose, t]);
  const loading = !home.data && !home.isError;
  useEffect(() => (loading ? announce(t('common.loading')) : undefined), [loading, t]);
  if (!home.data) {
    if (!loading) return null;
    return <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View testID="saved-room-openings-loading" accessibilityViewIsModal style={{ flex: 1, backgroundColor: colors.ink[50] }}>
        <AppBar title={t('capture.home.review.openingsTitle', { name: roomName })} back onBack={onClose} />
        <Spinner />
      </View>
    </Modal>;
  }
  const space = spaceId ?? undefined;
  return <HomeRoomOpenings homeId={homeId} roomId={roomId} roomName={roomName} home={home.data} spaceId={space} placedSpaceIds={NO_PLACED}
    connectedIds={connectedOpeningIds(home.data, space)} disabled={!space}
    lockedNote={t('capture.home.review.openingsReadOnly')} onClose={onClose} />;
}
