import { STAIR_PRESETS, type StairPresetId } from '@keyif/scene-engine';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing, typography } from '../../theme';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { Button } from '../../ui';
import { Drawing, type DrawingId } from './drawings';

const ART: Record<StairPresetId, DrawingId> = {
  'straight-simple': 'STRAIGHT',
  'l-landing-glass': 'L',
  'u-landing-balusters': 'U',
  'u-winders-lowwall': 'WINDERS',
  'spiral-pole': 'SPIRAL',
  'ours-1-2': 'WINDERS',
  'ours-2-3': 'U',
};

/** P3-6g G3: "Hazır örnekler" — one card per ready example (a disabled one says "soon") and Undo for the last preset. */
export function PresetsRow({ canUndo, disabled, onApply, onUndo }: {
  canUndo: boolean; disabled: boolean; onApply: (id: StairPresetId) => void; onUndo: () => void;
}) {
  const { t } = useTranslation();
  return <View testID="stair-presets" style={{ gap: spacing[2] }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing[2] }}>
      <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{t('homes.stairs.editor.presets')}</Text>
      <Button testID="stair-undo" size="sm" variant="secondary" disabled={disabled || !canUndo} onPress={onUndo}>{t('homes.stairs.editor.undo')}</Button>
    </View>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      {STAIR_PRESETS.map((p) => {
        const off = disabled || !p.enabled;
        const name = t(`homes.stairs.editor.preset.${p.id}.name`);
        const hint = p.enabled ? t(`homes.stairs.editor.preset.${p.id}.hint`) : t('homes.stairs.editor.soon');
        return <Pressable key={p.id} testID={`stair-preset-${p.id}`} accessibilityRole="button" accessibilityLabel={`${name}. ${hint}`} accessibilityState={{ disabled: off }} disabled={off} onPress={() => onApply(p.id)}
          style={({ pressed }) => ({ flexGrow: 1, flexBasis: '45%', minHeight: 44, alignItems: 'center', gap: spacing[1], padding: spacing[2], borderRadius: radii.md, borderWidth: 1,
            borderColor: colors.ink[200], backgroundColor: colors.white, opacity: off ? 0.55 : pressed ? 0.75 : 1 })}>
          <Drawing id={ART[p.id]} color={colors.ink[700]} />
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold, textAlign: 'center' }}>{name}</Text>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], fontSize: typography.sizes[14], textAlign: 'center' }}>{hint}</Text>
        </Pressable>;
      })}
    </View>
  </View>;
}
