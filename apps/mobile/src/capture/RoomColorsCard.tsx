import { Switch, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSession } from '../auth/session';
import { Button, Card } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { spacing } from '../theme';
import { colorName } from './colors';
import { stripRoomScanColors } from './rawScans';
import { useCaptureStore } from './store';

export function ColorSwatch({ hex, label, testID, accessible = true }: { hex: string; label?: string; testID?: string; accessible?: boolean }) {
  const { t } = useTranslation();
  return <View testID={testID} accessible={accessible}
    accessibilityLabel={accessible ? [label, t(`capture.colors.names.${colorName(hex)}`)].filter(Boolean).join(': ') : undefined}
    style={{ width: 24, height: 24, borderRadius: 6, borderWidth: 1, borderColor: '#666666', backgroundColor: hex }} />;
}
export function RoomColorsCard() {
  const { t } = useTranslation();
  const { input, saveColors, rawHasColors, rawScanId, roomId, saving, colorStripPending, colorStripError } = useCaptureStore();
  const owner = useSession((state) => state.principal?.id);
  if (!input) return null;
  const swatches = [
    ...(input.surfaceColors?.floor ? [{ hex: input.surfaceColors.floor, label: t('capture.colors.floor') }] : []),
    ...(input.surfaceColors?.ceiling ? [{ hex: input.surfaceColors.ceiling, label: t('capture.colors.ceiling') }] : []),
    ...(input.surfaceColors?.walls ?? []).map((wall) => ({ hex: wall.colorHex, label: t('capture.colors.wall', { number: wall.wallIndex + 1 }) })),
  ];
  const any = swatches.length > 0 || input.capturedObjects.some((object) => !!object.colorHex);
  async function stripRaw() {
    const current = useCaptureStore.getState();
    if (!owner || !rawScanId || current.rawScanId !== rawScanId || current.colorStripPending || current.saving
      || useSession.getState().principal?.id !== owner) return;
    useCaptureStore.setState({ saveColors: false, colorStripPending: true, colorStripError: false });
    try { await stripRoomScanColors(owner, rawScanId); }
    catch {
      if (useSession.getState().principal?.id === owner && useCaptureStore.getState().rawScanId === rawScanId) {
        // Failed local erasure must never turn uploading back on.
        useCaptureStore.setState({ saveColors: false, colorStripError: true });
      }
    } finally {
      if (useSession.getState().principal?.id === owner && useCaptureStore.getState().rawScanId === rawScanId) useCaptureStore.setState({ colorStripPending: false });
    }
  }
  async function toggle(value: boolean) {
    const current = useCaptureStore.getState();
    if (current.colorStripPending || current.roomId || current.saving || current.input !== input || value === current.saveColors) return;
    useCaptureStore.setState({ saveColors: value });
    if (!value) await stripRaw();
  }
  return <Card testID="capture-colors" style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.colors.title')}</Text>
    {!any ? <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t(rawHasColors ? 'capture.colors.nothingToShow' : 'capture.colors.empty')}</Text> :
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[3] }}>
        {swatches.map((swatch) => <View key={swatch.label} accessible
          accessibilityLabel={`${swatch.label}: ${t(`capture.colors.names.${colorName(swatch.hex)}`)}`} style={{ gap: spacing[2] }}>
          <ColorSwatch {...swatch} accessible={false} /><Text accessible={false} maxFontSizeMultiplier={MAX_FONT_SCALE}>{swatch.label}</Text>
        </View>)}
      </View>}
    {rawHasColors && <>
      <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flexShrink: 1 }}>{t('capture.colors.save')}</Text>
        <Switch testID="capture-save-colors" accessibilityLabel={t('capture.colors.save')} value={saveColors}
          disabled={!!roomId || saving || colorStripPending} onValueChange={(value) => { void toggle(value); }} />
      </View>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.colors.help')}</Text>
    </>}
    {colorStripError && <>
      <Text testID="capture-color-strip-error" accessibilityRole="alert" accessibilityLiveRegion="assertive"
        maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.colors.stripError')}</Text>
      <Button testID="capture-color-strip-retry" variant="secondary" disabled={saving || colorStripPending}
        onPress={() => { void stripRaw(); }}>{t('capture.colors.retry')}</Button>
    </>}
  </Card>;
}
