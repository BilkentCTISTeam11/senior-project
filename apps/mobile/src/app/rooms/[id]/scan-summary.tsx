import { Redirect, useLocalSearchParams } from 'expo-router';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { useQuery } from '@tanstack/react-query';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../../api/client';
import { useSession } from '../../../auth/session';
import { categoryLabel } from '../../../capture/categoryLabel';
import { hasCaptureConsent } from '../../../capture/flow';
import { usePurgeWithdrawnRoomScans } from '../../../capture/rawScans';
import { captureSummaryQueryKey, readCaptureSummaries, summaryObjectAttributes } from '../../../capture/summaryStorage';
import { FloorPlanCanvas } from '../../../rooms/FloorPlanCanvas';
import { useRoom } from '../../../rooms/rooms.api';
import { spacing } from '../../../theme';
import { MAX_FONT_SCALE } from '../../../ui/fontScale';
import { AppBar, Button, Card, EmptyState, Screen, Spinner } from '../../../ui';

export default function ScanSummary() {
  const { id = '' } = useLocalSearchParams<{ id: string }>();
  const { t, i18n } = useTranslation();
  const authenticated = useSession((state) => state.status === 'authenticated');
  const owner = useSession((state) => state.principal?.id);
  const me = useMe();
  const room = useRoom(id, authenticated);
  const purged = usePurgeWithdrawnRoomScans(me.data?.consents);
  const consent = hasCaptureConsent(me.data?.consents);
  const local = useQuery({
    queryKey: captureSummaryQueryKey(owner),
    queryFn: () => readCaptureSummaries(owner!),
    enabled: authenticated && !!owner && consent && purged,
  });
  if (!authenticated) return <Redirect href={{ pathname: '/auth/gate', params: { feature: 'rooms', returnTo: `/rooms/${id}/scan-summary` } }} />;
  const parsed = RoomDocumentSchema.safeParse(room.data?.document);
  const summary = !me.isPending && consent && purged ? local.data?.find((entry) => entry.roomId === id) : undefined;
  const document = parsed.success ? parsed.data : null;
  return <Screen scroll>
    <AppBar title={t('scanSummary.title')} back safeArea={false} />
    {room.isPending ? <Spinner /> : room.isError || !document ?
      <EmptyState title={t('common.error')} body={t('scanSummary.loadError')} action={<Button onPress={() => { void room.refetch(); }}>{t('common.retry')}</Button>} /> :
      <View testID="scan-summary" style={{ gap: spacing[4] }}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} accessibilityRole="header">{room.data?.name}</Text>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('scanSummary.currentRoom')}</Text>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden><FloorPlanCanvas document={document} objects={document.capturedObjects.filter((object) => object.visible)} /></View>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} testID="scan-summary-counts">{t('capture.counts', { walls: document.floorPolygon.length, openings: document.openings.length, objects: document.capturedObjects.length })}</Text>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.ceiling', { height: document.ceilingHeight.toFixed(1) })}</Text>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('scanSummary.area', { area: room.data?.area.toLocaleString(i18n.language, { maximumFractionDigits: 2 }) })}</Text>
        <Card style={{ gap: spacing[3] }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} accessibilityRole="header">{t('capture.furniture')}</Text>
          {document.capturedObjects.map((object, index) => {
            const key = categoryLabel(object.category, summaryObjectAttributes(summary, document.capturedObjects, index));
            return <Text key={object.id} testID={`scan-summary-object-${index}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('scanSummary.object', { category: key ? t(key) : object.category, index: index + 1, visibility: t(object.visible ? 'scanSummary.visible' : 'scanSummary.hidden') })}</Text>;
          })}
          {!document.capturedObjects.length && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('scanSummary.noObjects')}</Text>}
        </Card>
        <Card testID="scan-summary-hints" style={{ gap: spacing[3] }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} accessibilityRole="header">{t('scanSummary.hints')}</Text>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('scanSummary.originalScan')}</Text>
          {me.isPending || !purged ? <Spinner /> : !consent ? <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('scanSummary.consentRequired')}</Text> : local.isPending ? <Spinner /> : !summary ? <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('scanSummary.onlyThisPhone')}</Text> : <>
            {!summary.hints.length && !summary.warnings.length && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('scanSummary.noHints')}</Text>}
            {summary.hints.map((hint, index) => <Text key={`${hint.code}-${index}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>{hint.code === 'OPEN_PLAN'
              ? hint.params.labels.length ? t('capture.hints.OPEN_PLAN', { labels: hint.params.labels.map((label) => t(`capture.sections.${label}`)).join(', ') }) : t('capture.hints.OPEN_PLAN_AREA')
              : t(`capture.hints.${hint.code}`, 'params' in hint ? hint.params : undefined)}</Text>)}
            {summary.warnings.map((warning, index) => <Text key={`${warning.code}-${index}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>{t(`capture.warnings.${warning.code}`, warning.params)}</Text>)}
          </>}
        </Card>
      </View>}
  </Screen>;
}
