import { useEffect, useRef } from 'react';
import { AccessibilityInfo, findNodeHandle, Modal, Platform, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography } from '../theme';
import { Button, Card } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';

/**
 * M9-3c (T4): the short notice before every detector-assisted scan. Not a consent: nothing is stored or sent. The photo line is
 * a condition of the draft ("[Fotoğraf izni varsa:]"): shown only when OBJECT_PHOTOS is current.
 */
export function ScanNotice({ visible, photos, onContinue, onCancel }: { visible: boolean; photos: boolean; onContinue: () => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const heading = useRef<Text>(null);
  useEffect(() => {
    if (!visible || (Platform.OS !== 'ios' && Platform.OS !== 'android')) return;
    const timer = setTimeout(() => {
      const handle = findNodeHandle(heading.current);
      if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
    }, 300);
    return () => clearTimeout(timer);
  }, [visible]);
  const items = t('consent.legal.notice.items', { returnObjects: true }) as unknown as string[];
  const detector = `${t('consent.legal.notice.detectorOn')}${photos ? ` ${t('consent.legal.notice.photos')}` : ''}`;
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View accessibilityViewIsModal style={{ flex: 1, justifyContent: 'center', padding: spacing.gutter, backgroundColor: '#0008' }}>
        <Card testID="scan-notice" style={{ gap: spacing[3] }}>
          <Text ref={heading} accessibilityRole="header" accessibilityLanguage="tr" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontSize: typography.sizes[17], fontWeight: typography.weights.semibold }}>
            {t('consent.legal.notice.title')}
          </Text>
          {[...items, detector].map((item, index) => (
            <Text key={index} accessibilityLanguage="tr" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>• {item}</Text>
          ))}
          <Button testID="scan-notice-continue" onPress={onContinue}>{t('consent.understood')}</Button>
          <Button testID="scan-notice-cancel" variant="secondary" onPress={onCancel}>{t('common.cancel')}</Button>
        </Card>
      </View>
    </Modal>
  );
}
