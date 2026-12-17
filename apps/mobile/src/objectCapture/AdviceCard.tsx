import { captureAdviceParts } from '@keyif/scene-schema';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { colors, spacing, typography } from '../theme';
import { Card } from '../ui';

export type AdviceEntry = { sentence: string; part: string | null; action?: ReactNode };
export type AdviceView = 'PENDING' | { entries: AdviceEntry[]; band: string | null; none: boolean };

/**
 * The sentences of advice entries through the shared, owner-approved texts (`captureAdviceParts`): an entry with an unknown
 * code or without a sentence is left out, never replaced by another text and never printed as a key. `action` may add a
 * control below an entry (06f's close-up); it is rendered beside the entry's text, not inside its accessibility group.
 */
export function useAdviceEntries(): (advice: readonly unknown[], action?: (entry: unknown, index: number) => ReactNode) => AdviceEntry[] {
  const { t, i18n } = useTranslation();
  const exists = (key: string) => i18n.exists(key);
  return (advice, action) => advice.flatMap((entry, index) => {
    const texts = captureAdviceParts(entry, (key) => t(key), exists);
    return texts ? [{ ...texts, ...(action ? { action: action(entry, index) } : {}) }] : [];
  });
}

/**
 * The card "Çekim önerileri" of OC-09 M1c and M1d: the title, each sentence with its part label, then `footer`, then the
 * "decides" line (left out with `decides={false}` where no model has been made yet, as before a shoot).
 */
export function ScanAdviceCard({ advice, stopped, testID = 'object-capture-advice', footer, decides = true }: {
  advice: AdviceView; stopped: boolean; testID?: string; footer?: ReactNode; decides?: boolean;
}) {
  const { t } = useTranslation();
  const muted = { color: colors.ink[700], fontSize: typography.sizes[14] };
  return <Card testID={testID} style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{t('objectCapture.advice.title')}</Text>
    {advice === 'PENDING'
      // No reason and no promise once polling has stopped (OC-09 D6): only that the tips are not ready.
      ? <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t(stopped ? 'objectCapture.advice.notReady' : 'objectCapture.advice.preparing')}</Text>
      : <>
        {/* The band is told by its words alone; every band looks the same. */}
        {advice.band && <Text testID="object-capture-band" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ alignSelf: 'flex-start', fontWeight: typography.weights.semibold, borderWidth: 1, borderColor: colors.ink[200], borderRadius: 999, paddingHorizontal: spacing[3], paddingVertical: spacing[1] }}>{advice.band}</Text>}
        {advice.entries.map((entry, index) => <View key={`${index}:${entry.sentence}`} style={{ gap: spacing[2] }}>
          <View accessible style={{ gap: spacing[1] }}>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{entry.sentence}</Text>
            {entry.part && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={muted}>{t('objectCapture.advice.part', { part: entry.part })}</Text>}
          </View>
          {entry.action}
        </View>)}
        {advice.none && !advice.entries.length && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.advice.none')}</Text>}
        {footer}
        {decides && (advice.entries.length > 0 || !!advice.band) && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={muted}>{t('objectCapture.advice.decides')}</Text>}
      </>}
  </Card>;
}
