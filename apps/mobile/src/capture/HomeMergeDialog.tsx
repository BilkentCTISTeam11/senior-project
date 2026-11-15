import { Modal, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing, typography } from '../theme';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { Button } from '../ui';

/**
 * P3-4d S3: the "Tek oda yap" dialog, in the style of `ConfirmDialog` (a centred card over a dim backdrop). `lines` is the confirmation
 * (the confirm button is shown); `refusal` is a refused merge (a sentence and a close button, no confirm). While `busy` both buttons are disabled.
 */
export function HomeMergeDialog({ lines, refusal, notice, busy, onConfirm, onClose }: {
  lines?: string[];
  /** A line above the list: the dry run was repeated because the home changed (the list is the new one). */
  notice?: string;
  refusal?: string;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return <Modal transparent visible animationType="fade" onRequestClose={busy ? () => undefined : onClose}>
    <View testID="merge-dialog" style={{ flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: spacing[5] }}>
      <View style={{ backgroundColor: colors.white, borderRadius: radii.card, padding: spacing[5], gap: spacing[4], maxHeight: '90%' }}>
        <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('homes.merge.title')}</Text>
        <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: spacing[2] }}>
          {notice !== undefined && refusal === undefined && <Text testID="merge-refreshed" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{notice}</Text>}
          {refusal !== undefined
            ? <Text testID="merge-refusal" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{refusal}</Text>
            : (lines ?? []).map((line, i) => <Text key={i} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{line}</Text>)}
        </ScrollView>
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: spacing[2] }}>
          {refusal !== undefined
            ? <Button testID="merge-cancel" variant="secondary" disabled={busy} onPress={onClose}>{t('common.close')}</Button>
            : <>
              <Button testID="merge-cancel" variant="ghost" disabled={busy} onPress={onClose}>{t('common.cancel')}</Button>
              <Button testID="merge-confirm" variant="danger" loading={busy} onPress={onConfirm}>{t('homes.merge.confirm')}</Button>
            </>}
        </View>
      </View>
    </View>
  </Modal>;
}
