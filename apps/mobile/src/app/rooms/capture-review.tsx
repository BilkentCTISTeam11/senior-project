import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { ROOM_CEILING_MIN, ROOM_CEILING_MAX, type RoomDocument } from '@keyif/scene-schema';
import { Share, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { queryClient } from '../../api/queryClient';
import { useSession } from '../../auth/session';
import { roomScanFileURL } from '../../capture/rawScans';
import { captureErrorRoute, saveCapture } from '../../capture/flow';
import { discardCapture, setObjectVisible, useCaptureStore } from '../../capture/store';
import { FloorPlanCanvas } from '../../rooms/FloorPlanCanvas';
import { placementSearch } from '../../rooms/placement';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { spacing } from '../../theme';
import { AppBar, Button, Checkbox, Field, Screen, toast } from '../../ui';

export default function CaptureReview() {
  const { place } = useLocalSearchParams<{ place?: string }>();
  const { t } = useTranslation();
  const { input, warnings, name, saving, roomId, rawScanId } = useCaptureStore();
  const ownerKey = useSession((state) => state.principal?.id);
  if (!input) return <Redirect href={`/rooms/capture${placementSearch(place)}`} />;
  const document: RoomDocument = {
    schemaVersion: 1,
    source: 'CAPTURE',
    originClass: 'A',
    ...input,
    openings: input.openings.map((o, i) => ({
      ...o,
      id: `opening-${i}`,
      sillHeight: o.sillHeight ?? 0,
      swing: o.swing ?? 'NONE',
    })),
    capturedObjects: input.capturedObjects.map((o, i) => ({
      ...o,
      id: `object-${i}`,
      userCorrected: o.userCorrected ?? false,
    })),
    raisedAreas: [],
  };
  async function save() {
    try {
      const designId = await saveCapture();
      if (designId) {
        discardCapture();
        router.replace(`/editor/${designId}${placementSearch(place)}`);
      }
    } catch (error) {
      const reason = captureErrorRoute(error);
      if (reason === 'consent') {
        useCaptureStore.setState({ consent: false });
        await queryClient.invalidateQueries({ queryKey: ['me'], refetchType: 'all' });
        router.replace(`/rooms/capture${placementSearch(place)}`);
      } else if (reason) router.push(`/plans?reason=${reason}`);
      else toast.show(t('common.error'));
    }
  }
  function ceiling(delta: number) {
    if (!input || roomId || saving) return;
    const ceilingHeight =
      Math.round(
        Math.max(ROOM_CEILING_MIN, Math.min(ROOM_CEILING_MAX, input.ceilingHeight + delta)) * 10,
      ) / 10;
    useCaptureStore.setState({ input: { ...input, ceilingHeight } });
  }
  return (
    <Screen scroll>
      <AppBar title={t('capture.review')} back safeArea={false} />
      <View style={{ gap: spacing[4] }}>
        <FloorPlanCanvas document={document} objects={document.capturedObjects} />
        <Text testID="capture-counts">
          {t('capture.counts', {
            walls: input.floorPolygon.length,
            openings: input.openings.length,
            objects: input.capturedObjects.length,
          })}
        </Text>
        {warnings.map((warning) => (
          <Text key={warning.code}>{t(`capture.warnings.${warning.code}`, warning.params)}</Text>
        ))}
        <Field
          maxFontSizeMultiplier={MAX_FONT_SCALE}
          testID="capture-name"
          label={t('rooms.name')}
          value={name}
          maxLength={80}
          editable={!roomId && !saving}
          onChangeText={(value) => useCaptureStore.setState({ name: value })}
        />
        <Text>{t('capture.ceiling', { height: input.ceilingHeight.toFixed(1) })}</Text>
        <View style={{ flexDirection: 'row', gap: spacing[3] }}>
          <Button
            style={{ flex: 1 }}
            accessibilityLabel={t('capture.lowerCeiling')}
            disabled={!!roomId || saving || input.ceilingHeight <= ROOM_CEILING_MIN}
            onPress={() => ceiling(-0.1)}
          >
            {t('capture.lowerCeiling')}
          </Button>
          <Button
            style={{ flex: 1 }}
            accessibilityLabel={t('capture.raiseCeiling')}
            disabled={!!roomId || saving || input.ceilingHeight >= ROOM_CEILING_MAX}
            onPress={() => ceiling(0.1)}
          >
            {t('capture.raiseCeiling')}
          </Button>
        </View>
        <Text>{t('capture.furniture')}</Text>
        {input.capturedObjects.map((object, index) => (
          <Checkbox
            key={index}
            testID={`capture-object-${index}`}
            disabled={!!roomId || saving}
            checked={object.visible}
            label={t('capture.objectVisible', { category: object.category, index: index + 1 })}
            onChange={(visible) => setObjectVisible(index, visible)}
          />
        ))}
        {!!roomId && <Text>{t('capture.roomSaved')}</Text>}
        {rawScanId && ownerKey && (
          <Button
            testID="capture-share-raw"
            variant="secondary"
            disabled={saving}
            onPress={() => {
              void roomScanFileURL(ownerKey, rawScanId)
                .then((url) => {
                  if (useSession.getState().principal?.id === ownerKey) return Share.share({ url });
                })
                .catch(() => toast.show(t('common.error')));
            }}
          >
            {t('capture.shareRaw')}
          </Button>
        )}
        <Button
          testID="capture-save"
          block
          loading={saving}
          disabled={!name.trim()}
          onPress={() => {
            void save();
          }}
        >
          {t('capture.save')}
        </Button>
        <Button
          variant="secondary"
          disabled={saving}
          onPress={() => {
            discardCapture();
            router.replace(`/rooms/capture${placementSearch(place)}`);
          }}
        >
          {t('capture.again')}
        </Button>
      </View>
    </Screen>
  );
}
