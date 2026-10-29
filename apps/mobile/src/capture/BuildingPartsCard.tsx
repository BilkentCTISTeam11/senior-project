import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Card } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { spacing } from '../theme';
import { captureCategoryName, captureLocale } from './captureCategoryName';
import { setSaveAsStructure } from './store';
import type { DerivedRoomStructure } from './structures';
import type { CaptureRoomInput } from './types';

export function BuildingPartsCard({ input, derived, disabled }: {
  input: CaptureRoomInput; derived: DerivedRoomStructure; disabled: boolean;
}) {
  const { t } = useTranslation();
  if (!derived.candidates.length) return null;
  return <Card testID="capture-building-parts" style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.structure.title')}</Text>
    {derived.candidates.map((candidate) => {
      const object = input.capturedObjects[candidate.index]!;
      const label = captureCategoryName(object.category, undefined, captureLocale(), object.rawCategory) ?? object.category;
      return <View key={candidate.index} style={{ gap: spacing[2] }}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{label}</Text>
        <Pressable testID={`capture-structure-${candidate.index}`} accessibilityRole="switch"
          accessibilityLabel={t('capture.structure.switch', { name: label })}
          accessibilityState={{ checked: candidate.enabled, disabled }} disabled={disabled}
          style={{ minHeight: 44, minWidth: 44, justifyContent: 'center' }}
          onPress={() => setSaveAsStructure(candidate.index, !candidate.enabled)}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{`${candidate.enabled ? '☑' : '☐'} ${t('capture.structure.save')}`}</Text>
        </Pressable>
        <Text testID={`capture-structure-result-${candidate.index}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>
          {candidate.converted ? t('capture.structure.converted') : t('capture.structure.fallback', { reason: t(`capture.structure.reasons.${candidate.reason ?? 'off'}`) })}
        </Text>
      </View>;
    })}
  </Card>;
}
