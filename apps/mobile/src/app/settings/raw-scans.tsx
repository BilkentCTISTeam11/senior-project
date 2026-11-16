import { useFocusEffect } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Share, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../auth/session';
import { useMe } from '../../api/client';
import {
  deleteRoomScan,
  deleteRoomScans,
  listRoomScans,
  roomScanFileURL,
  usePurgeWithdrawnRoomScans,
} from '../../capture/rawScans';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { ErrorText } from '../../ui/ErrorText';
import { spacing } from '../../theme';
import { useDetectorSweepSettled } from '../../capture/detectorConsentPurge';
import { AppBar, Button, Card, Screen, Spinner, toast } from '../../ui';

export default function RawScans() {
  const ownerKey = useSession((state) => state.principal?.id);
  return <Library key={ownerKey ?? 'guest'} ownerKey={ownerKey} />;
}

function Library({ ownerKey }: { ownerKey: string | undefined }) {
  const { t, i18n } = useTranslation();
  const [confirm, setConfirm] = useState<{ id: string } | 'all' | null>(null);
  const [busy, setBusy] = useState(false);
  const me = useMe();
  const purgeSettled = usePurgeWithdrawnRoomScans(me.data?.consents);
  // M9-3c: nothing is listed or shared before the detector data of a withdrawn consent is stripped.
  const detectorSettled = useDetectorSweepSettled(me.data);
  // An unreachable `/me` (offline) must not lock the person out of listing and deleting their scans.
  const enabled = !!ownerKey && !me.isPending && purgeSettled && (me.isError || detectorSettled);
  const query = useQuery({
    queryKey: ['rawScans', ownerKey],
    queryFn: () => (ownerKey ? listRoomScans(ownerKey) : Promise.resolve([])),
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  });
  const { refetch } = query;
  const canRefetch = useRef(enabled);
  const firstFocus = useRef(true);
  useEffect(() => {
    canRefetch.current = enabled;
  }, [enabled]);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      if (canRefetch.current) void refetch();
    }, [refetch]),
  );
  const scans = enabled ? (query.data ?? []) : [];
  // Sharing a raw scan hands out room geometry: test builds only (owner decision 2026-11-10); Release keeps list and delete.
  async function share(id: string) {
    if (!__DEV__ || !ownerKey || busy) return;
    setBusy(true);
    try {
      const url = await roomScanFileURL(ownerKey, id);
      if (useSession.getState().principal?.id === ownerKey) await Share.share({ url });
    } catch {
      toast.show(t('common.error'));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!ownerKey || !confirm || busy) return;
    setBusy(true);
    try {
      if (confirm === 'all') await deleteRoomScans(ownerKey);
      else await deleteRoomScan(ownerKey, confirm.id);
      setConfirm(null);
    } catch {
      toast.show(t('common.error'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen scroll>
      <AppBar title={t('rawScans.title')} back safeArea={false} />
      <View style={{ gap: spacing[4] }}>
        <ErrorText testID="raw-scans-error">{enabled && query.isError ? t('common.error') : null}</ErrorText>
        {ownerKey && (me.isPending || !purgeSettled || query.isPending) ? (
          <Spinner />
        ) : query.isError ? (
          <>
            <Button
              onPress={() => {
                void refetch();
              }}
            >
              {t('common.retry')}
            </Button>
          </>
        ) : scans.length === 0 ? (
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('rawScans.empty')}</Text>
        ) : (
          scans.map((scan) => {
            const date = new Date(scan.createdAt).toLocaleString(i18n.language);
            return (
              <Card key={scan.id} testID={`raw-scan-${scan.id}`} style={{ gap: spacing[3] }}>
                <Text maxFontSizeMultiplier={MAX_FONT_SCALE} accessibilityRole="header">{date}</Text>
                {scan.homeCapture && Number.isInteger(scan.homeCapture.index) && (
                  <Text testID={`raw-scan-home-${scan.id}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('rawScans.homeRoom', { n: scan.homeCapture.index + 1 })}</Text>
                )}
                <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>
                  {t('rawScans.size', {
                    size: (scan.bytes / 1024).toLocaleString(i18n.language, {
                      maximumFractionDigits: 1,
                    }),
                  })}
                </Text>
                {scan.summary && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.counts', scan.summary)}</Text>}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[3] }}>
                  {__DEV__ && (
                    <Button
                      variant="secondary"
                      disabled={busy}
                      accessibilityLabel={t('rawScans.shareLabel', { date })}
                      testID={`raw-scan-share-${scan.id}`}
                      onPress={() => {
                        void share(scan.id);
                      }}
                    >
                      {t('capture.shareRaw')}
                    </Button>
                  )}
                  <Button
                    variant="danger"
                    disabled={busy}
                    accessibilityLabel={t('rawScans.deleteLabel', { date })}
                    testID={`raw-scan-delete-${scan.id}`}
                    onPress={() => setConfirm({ id: scan.id })}
                  >
                    {t('rawScans.delete')}
                  </Button>
                </View>
              </Card>
            );
          })
        )}
        {scans.length > 0 && (
          <Button
            variant="danger"
            disabled={busy}
            testID="raw-scans-delete-all"
            onPress={() => setConfirm('all')}
          >
            {t('rawScans.deleteAll')}
          </Button>
        )}
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('rawScans.retention')}</Text>
      </View>
      <Modal
        visible={confirm !== null}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!busy) setConfirm(null);
        }}
      >
        <View
          accessibilityViewIsModal
          style={{
            flex: 1,
            justifyContent: 'center',
            padding: spacing.gutter,
            backgroundColor: '#0008',
          }}
        >
          <Card style={{ gap: spacing[4] }}>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>
              {t(confirm === 'all' ? 'rawScans.deleteAllConfirm' : 'rawScans.deleteConfirm')}
            </Text>
            <Button
              variant="danger"
              loading={busy}
              testID="raw-scans-confirm-delete"
              onPress={() => {
                void remove();
              }}
            >
              {t(confirm === 'all' ? 'rawScans.deleteAll' : 'rawScans.delete')}
            </Button>
            <Button variant="secondary" disabled={busy} onPress={() => setConfirm(null)}>
              {t('common.cancel')}
            </Button>
          </Card>
        </View>
      </Modal>
    </Screen>
  );
}
