import { useCallback, useEffect, useState } from 'react';
import { Share, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { captureNativeErrorCode } from '../../capture/capture';
import {
  deleteMultiRoomProbes,
  isMultiRoomProbeAvailable,
  listMultiRoomProbes,
  startMultiRoomProbe,
  type MultiRoomDetectorMode,
  type MultiRoomProbeRun,
  type MultiRoomStartWith,
} from '../../capture/multiRoomProbe';
import i18n from '../../i18n';
import { spacing } from '../../theme';
import { AppBar, Button, Card, Chip, ChipRow, Screen, toast } from '../../ui';
import { ErrorText } from '../../ui/ErrorText';
import { MAX_FONT_SCALE } from '../../ui/fontScale';

/** P3-1c: run-start refusals of an exterior-first run (native error codes) and their messages. */
const REFUSAL_KEYS: Record<string, string> = {
  REFUSED_BATTERY: 'dev.multiroom.refusedBattery',
  REFUSED_THERMAL: 'dev.multiroom.refusedThermal',
};
/** End reasons with their own text; every other native reason is shown as its code. */
const REASON_KEYS: Record<string, string> = { overlayRefused: 'dev.multiroom.overlayRefused' };

/** P3-1 dev-only multi-room session probe. Renders nothing outside development builds. */
export default function MultiRoomProbeRoute() {
  if (!__DEV__) return null;
  return <MultiRoomProbeScreen />;
}

function MultiRoomProbeScreen() {
  const { t } = useTranslation();
  const available = isMultiRoomProbeAvailable();
  const [runs, setRuns] = useState<MultiRoomProbeRun[]>([]);
  const [busy, setBusy] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [detector, setDetector] = useState<MultiRoomDetectorMode>('off');
  const [startWith, setStartWith] = useState<MultiRoomStartWith>('room');
  const [overlay, setOverlay] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reasonText = (reason: string) => (REASON_KEYS[reason] ? t(REASON_KEYS[reason]) : reason);

  const refresh = useCallback(async () => {
    try {
      setRuns(await listMultiRoomProbes());
    } catch {
      setError(t('common.error'));
    }
  }, [t]);
  useEffect(() => {
    let active = true;
    listMultiRoomProbes().then(
      (value) => { if (active) setRuns(value); },
      () => { if (active) setError(t('common.error')); },
    );
    return () => { active = false; };
  }, [t]);

  async function start() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await startMultiRoomProbe({ presentFallback: fallback, detector, startWith, overlay });
      toast.show(t('dev.multiroom.saved', { rooms: result.rooms, built: result.builtRooms, reason: reasonText(result.endReason) }));
    } catch (failure) {
      const code = captureNativeErrorCode(failure) ?? 'UNKNOWN';
      setError(REFUSAL_KEYS[code] ? t(REFUSAL_KEYS[code]) : t('dev.multiroom.failed', { code }));
    } finally {
      setBusy(false);
      await refresh();
    }
  }
  async function share(run: MultiRoomProbeRun) {
    try {
      await Share.share({ url: run.fileUrl });
    } catch {
      toast.show(t('common.error'));
    }
  }
  async function removeAll() {
    if (busy) return;
    setBusy(true);
    try {
      await deleteMultiRoomProbes();
    } catch {
      setError(t('common.error'));
    } finally {
      setConfirm(false);
      setBusy(false);
      await refresh();
    }
  }

  return (
    <Screen scroll>
      <AppBar title={t('dev.multiroom.title')} back safeArea={false} />
      <View style={{ gap: spacing[4], paddingBottom: spacing[8] }}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('dev.multiroom.hint')}</Text>
        {!available && <Text testID="multiroom-unavailable" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('dev.multiroom.unavailable')}</Text>}
        <ChipRow>
          <Chip testID="multiroom-fallback" active={fallback} accessibilityRole="switch" accessibilityState={{ checked: fallback }}
            disabled={busy} onPress={() => setFallback((value) => !value)}>
            {t('dev.multiroom.fallback')}
          </Chip>
        </ChipRow>
        <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.detector.title')}</Text>
        <ChipRow>
          {(['off', 'ane'] as const).map((mode) => (
            <Chip key={mode} testID={`multiroom-detector-${mode}`} active={detector === mode} accessibilityRole="radio"
              accessibilityState={{ checked: detector === mode }} disabled={busy} onPress={() => setDetector(mode)}>
              {t(`capture.detector.${mode}`)}
            </Chip>
          ))}
        </ChipRow>
        <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('dev.multiroom.startWith')}</Text>
        <ChipRow>
          {(['room', 'exterior'] as const).map((value) => (
            <Chip key={value} testID={`multiroom-start-${value}`} active={startWith === value} accessibilityRole="radio"
              accessibilityState={{ checked: startWith === value }} disabled={busy} onPress={() => setStartWith(value)}>
              {t(value === 'room' ? 'dev.multiroom.startRoom' : 'dev.multiroom.startExterior')}
            </Chip>
          ))}
          <Chip testID="multiroom-overlay" active={overlay} accessibilityRole="switch" accessibilityState={{ checked: overlay }}
            disabled={busy} onPress={() => setOverlay((value) => !value)}>
            {t('dev.multiroom.overlay')}
          </Chip>
        </ChipRow>
        <Button testID="multiroom-start" block loading={busy} disabled={!available || busy} onPress={() => void start()}>
          {t('dev.multiroom.start')}
        </Button>
        <ErrorText testID="multiroom-error">{error}</ErrorText>
        {runs.length === 0 ? (
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('dev.multiroom.empty')}</Text>
        ) : (
          runs.map((run) => {
            const date = new Date(run.startedAt).toLocaleString(i18n.language);
            return (
              <Card key={run.id} testID={`multiroom-run-${run.id}`} style={{ gap: spacing[2] }}>
                <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{date}</Text>
                <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>
                  {t('dev.multiroom.runSummary', { rooms: run.rooms, built: run.builtRooms, reason: run.endPending ? `${reasonText(run.endReason)}…` : reasonText(run.endReason) })}
                </Text>
                <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>
                  {t(run.structureOk ? 'dev.multiroom.structureOk' : 'dev.multiroom.structureFailed')}
                  {run.charging ? ` · ${t('dev.multiroom.charging')}` : ''}
                  {` · v${run.version ?? 1}`}
                  {run.detector && run.detector !== 'off' ? ` · ${t(`capture.detector.${run.detector}`, { defaultValue: run.detector })}` : ''}
                  {run.exteriorSegments ? ` · ${t('dev.multiroom.exteriorSummary', { n: run.exteriorSegments })}` : ''}
                </Text>
                <Button variant="secondary" disabled={busy} testID={`multiroom-share-${run.id}`}
                  accessibilityLabel={t('dev.multiroom.shareLabel', { date })} onPress={() => void share(run)}>
                  {t('dev.multiroom.share')}
                </Button>
              </Card>
            );
          })
        )}
        {runs.length > 0 && (confirm ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[3] }}>
            <Button variant="danger" testID="multiroom-delete-confirm" disabled={busy} onPress={() => void removeAll()}>
              {t('dev.multiroom.deleteConfirm')}
            </Button>
            <Button variant="ghost" disabled={busy} onPress={() => setConfirm(false)}>{t('common.cancel')}</Button>
          </View>
        ) : (
          <Button variant="danger" testID="multiroom-delete" disabled={busy} onPress={() => setConfirm(true)}>
            {t('dev.multiroom.deleteAll')}
          </Button>
        ))}
      </View>
    </Screen>
  );
}
